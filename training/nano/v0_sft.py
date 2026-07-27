"""SFT court, IDENTIQUE pour les deux bras du VERROU 0 (EXEC et CONTROL).

C'est l'intervention elle-même : seul le contenu de "target" diffère entre les bras
(cibles vraies vs cibles permutées). Tout le reste — ordre des batches, masquage,
hyperparamètres, graine — doit être bit-à-bit identique, sinon la comparaison ne
mesure plus la sémantique d'exécution mais un artefact d'entraînement.

Deux propriétés portent la validité de l'expérience, et sont donc journalisées :
  - le MASQUE : seuls les tokens de la cible reçoivent un gradient. Le préfixe
    (système + programme + amorce assistant) est à -100. Vérifié à chaque run en
    redécodant les tokens supervisés de l'exemple 0.
  - le BUDGET : la somme des tokens supervisés. C'est le chiffre qui prouve que les
    deux bras ont vu la même quantité de supervision. Il est écrit dans train_stats.json.

Entrée : JSONL avec au minimum les champs "prompt" (tour user, texte brut) et "target"
(tour assistant). Le gabarit de chat est appliqué ICI, pas dans les données.
"""

from __future__ import annotations

import argparse
import json
import math
import pathlib
import random
import time

import numpy as np
import torch
from torch.optim import AdamW
from transformers import AutoModelForCausalLM, AutoTokenizer, get_cosine_schedule_with_warmup

IGNORE = -100


def encode(tok, prompt: str, target: str, max_len: int) -> tuple[list[int], list[int], int]:
    """Séquence complète + labels masqués. Renvoie aussi le nb de tokens coupés à droite.

    Les deux moitiés sont tokenisées SÉPARÉMENT puis concaténées. Conséquence voulue :
    aucune fusion BPE ne peut traverser la frontière préfixe/cible, donc le masque est
    exact par construction ; et le préfixe vu à l'entraînement est exactement celui que
    le modèle verra à l'inférence (apply_chat_template + add_generation_prompt).

    Le terminateur <|im_end|> est supervisé AVEC la cible : sans lui le modèle n'apprend
    jamais à s'arrêter et toute génération part jusqu'à max_new_tokens.
    """
    prefix = tok.apply_chat_template(
        [{"role": "user", "content": prompt}], tokenize=False, add_generation_prompt=True)
    pre = tok(prefix, add_special_tokens=False)["input_ids"]
    tgt = tok(target, add_special_tokens=False)["input_ids"] + [tok.eos_token_id]
    ids = pre + tgt
    labels = [IGNORE] * len(pre) + tgt
    return ids[:max_len], labels[:max_len], max(0, len(ids) - max_len)


def collate(batch: list[tuple[list[int], list[int]]], pad_id: int, device: str) -> dict:
    """Padding à droite à la longueur du plus long du batch. Aucun tri par longueur :
    ça ferait diverger l'ordre des exemples entre les deux bras."""
    n = max(len(ids) for ids, _ in batch)
    ids = [row + [pad_id] * (n - len(row)) for row, _ in batch]
    att = [[1] * len(row) + [0] * (n - len(row)) for row, _ in batch]
    lab = [row + [IGNORE] * (n - len(row)) for _, row in batch]
    return {"input_ids": torch.tensor(ids, device=device),
            "attention_mask": torch.tensor(att, device=device),
            "labels": torch.tensor(lab, device=device)}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--epochs", type=int, default=2)
    ap.add_argument("--lr", type=float, default=1e-5)
    ap.add_argument("--bs", type=int, default=8)
    ap.add_argument("--accum", type=int, default=4)
    ap.add_argument("--max-len", type=int, default=768)
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--save-each-epoch", action="store_true",
                    help="sauve aussi <out>_ep<k> en fin de chaque epoch intermédiaire "
                         "(courbe de sanité, descriptive — n'entre dans aucune décision)")
    args = ap.parse_args()

    random.seed(args.seed)
    np.random.seed(args.seed)
    torch.manual_seed(args.seed)

    device = "cuda" if torch.cuda.is_available() else "cpu"
    # Poids maîtres en fp32, calcul en bf16 par autocast. Surtout PAS de poids bf16 purs :
    # au 1er pas AdamW |Δw| vaut exactement lr = 1e-5, ce qui est sous le demi-ulp bf16 dès
    # que |w| > 2,5e-3, donc l'arrondi au plus proche ramène la mise à jour à zéro. Mesuré
    # sur ce checkpoint : 82,3 % des poids INCHANGÉS après 1 pas, et exactement les mêmes
    # après 30 pas — l'arrondi n'accumule jamais, ces poids sont gelés pour tout le run.
    # Les deux bras seraient gelés pareil : le verrou rendrait un KILL numérique, pas un
    # KILL sémantique.
    print(f"[env] device={device} | poids fp32, calcul "
          f"{'bf16 (autocast)' if device == 'cuda' else 'fp32'} "
          f"| batch effectif={args.bs * args.accum}", flush=True)

    tok = AutoTokenizer.from_pretrained(args.model)
    rows = [json.loads(l) for l in pathlib.Path(args.data).read_text().splitlines() if l.strip()]
    if args.limit:
        rows = rows[: args.limit]

    data, n_ex_tronques, n_tok_tronques, n_vides = [], 0, 0, 0
    for r in rows:
        ids, lab, coupe = encode(tok, r["prompt"], r["target"], args.max_len)
        n_ex_tronques += coupe > 0
        n_tok_tronques += coupe
        # Préfixe déjà ≥ max_len : plus aucun token supervisé, la perte y serait NaN.
        # Ce critère ne dépend QUE du prompt, jamais de la cible : les deux bras
        # écartent donc exactement les mêmes exemples et gardent le même ordre.
        if all(x == IGNORE for x in lab):
            n_vides += 1
            continue
        data.append((ids, lab))

    tok_sup = sum(sum(x != IGNORE for x in lab) for _, lab in data)
    tok_tot = sum(len(ids) for ids, _ in data)
    print(f"\n[budget] exemples={len(data)} | TOKENS SUPERVISÉS={tok_sup} "
          f"| tokens totaux={tok_tot} | ratio={tok_sup / tok_tot:.3f}", flush=True)
    print(f"[troncature] {n_ex_tronques} exemples tronqués, {n_tok_tronques} tokens coupés, "
          f"{n_vides} exemples écartés (préfixe ≥ max_len)", flush=True)

    # Preuve du masquage, refaite à chaque run : les tokens supervisés doivent redonner
    # la cible et RIEN du prompt.
    ids0, lab0 = data[0]
    vus = tok.decode([i for i, l in zip(ids0, lab0) if l != IGNORE], skip_special_tokens=False)
    print(f"\n[masque] supervisé(ex.0) = {vus!r}")
    print(f"[masque] target(ex.0)     = {rows[0]['target']!r}")
    print(f"[masque] égal à target + <|im_end|> : "
          f"{vus == rows[0]['target'] + tok.eos_token}\n", flush=True)

    model = AutoModelForCausalLM.from_pretrained(args.model, dtype=torch.float32).to(device)
    model.train()

    mb_epoch = math.ceil(len(data) / args.bs)
    mb_total = mb_epoch * args.epochs
    n_steps = math.ceil(mb_total / args.accum)
    opt = AdamW(model.parameters(), lr=args.lr)
    sched = get_cosine_schedule_with_warmup(opt, round(0.03 * n_steps), n_steps)
    # L'ordre des batches ne dépend QUE de --seed : identique entre les deux bras.
    g = torch.Generator().manual_seed(args.seed)
    pad_id = tok.pad_token_id

    losses, buf, g_mb, t0 = [], [], 0, time.monotonic()
    for ep in range(args.epochs):
        perm = torch.randperm(len(data), generator=g).tolist()
        for k in range(0, len(data), args.bs):
            batch = collate([data[i] for i in perm[k: k + args.bs]], pad_id, device)
            with torch.autocast(device, dtype=torch.bfloat16, enabled=device == "cuda"):
                loss = model(**batch).loss
            (loss / args.accum).backward()
            buf.append(loss.item())
            g_mb += 1
            if g_mb % args.accum == 0 or g_mb == mb_total:
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                opt.step()
                sched.step()
                opt.zero_grad(set_to_none=True)
                losses.append(sum(buf) / len(buf))
                buf = []
                if len(losses) % 10 == 0 or len(losses) == n_steps:
                    el = time.monotonic() - t0
                    print(f"  ep{ep} pas {len(losses)}/{n_steps} | loss {losses[-1]:.4f} "
                          f"| {el:.0f}s | ETA {(n_steps - len(losses)) * el / len(losses) / 60:.1f}min",
                          flush=True)
        if args.save_each_epoch and ep < args.epochs - 1:
            inter = pathlib.Path(f"{args.out}_ep{ep + 1}")
            model.save_pretrained(inter)
            tok.save_pretrained(inter)
            print(f"  [checkpoint intermediaire] {inter}", flush=True)

    out = pathlib.Path(args.out)
    model.save_pretrained(out)
    tok.save_pretrained(out)
    stats = {
        "n_exemples": len(data),
        "tokens_supervises": tok_sup,
        "tokens_totaux": tok_tot,
        "ratio_supervise": round(tok_sup / tok_tot, 4),
        "n_exemples_tronques": n_ex_tronques,
        "n_tokens_tronques": n_tok_tronques,
        "n_exemples_ecartes": n_vides,
        "n_pas_optim": len(losses),
        "loss_initiale": round(losses[0], 4),
        "loss_finale": round(losses[-1], 4),
        "args": vars(args),
    }
    (out / "train_stats.json").write_text(json.dumps(stats, indent=2) + "\n")
    print(f"\n[fini] {out} | TOKENS SUPERVISÉS={tok_sup} | pas={len(losses)} "
          f"| loss {losses[0]:.4f} -> {losses[-1]:.4f}")


if __name__ == "__main__":
    main()
