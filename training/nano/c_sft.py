"""SFT du pilote C — dérivé de v0_sft.py (intact, instrument VERROU 0), plus :

  1. « targets » : 1 à 3 représentants par problème (amendement d). Un SEUL est vu par
     époque — rotation déterministe à partir du principal (index 0, plus forte log-prob
     sous BASE). Pondération uniforme par problème : une apparition par époque.
  2. --token-budget : appariement des bras sur les TOKENS SUPERVISÉS (critère prioritaire
     du pré-enregistrement). Le plan d'entraînement complet est déroulé À L'AVANCE et
     coupé au premier exemple qui atteint le budget ; le scheduler couvre exactement les
     pas du plan. Les tokens priment, l'écart de pas entre bras est rapporté.

Tout le reste est bit-à-bit v0_sft : poids maîtres fp32 + autocast bf16 (jamais bf16
pur), masque prouvé au run, ordre des batches fonction de --seed seule.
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

from v0_sft import IGNORE, collate, encode


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--epochs", type=int, default=2,
                    help="plafond d'époques ; avec --token-budget la coupe tombe avant")
    ap.add_argument("--token-budget", type=int, default=0,
                    help="tokens supervisés totaux ; 0 = pas de coupe")
    ap.add_argument("--lr", type=float, default=1e-5)
    ap.add_argument("--bs", type=int, default=8)
    ap.add_argument("--accum", type=int, default=4)
    ap.add_argument("--max-len", type=int, default=768)
    ap.add_argument("--seed", type=int, default=0)
    args = ap.parse_args()

    random.seed(args.seed)
    np.random.seed(args.seed)
    torch.manual_seed(args.seed)

    device = "cuda" if torch.cuda.is_available() else "cpu"
    tok = AutoTokenizer.from_pretrained(args.model)
    rows = [json.loads(l) for l in pathlib.Path(args.data).read_text().splitlines() if l.strip()]

    variants, n_vides = [], 0
    for r in rows:
        tgts = r["targets"] if "targets" in r else [r["target"]]
        encs = []
        for t in tgts:
            ids, lab, _ = encode(tok, r["prompt"], t, args.max_len)
            if not all(x == IGNORE for x in lab):
                encs.append((ids, lab))
        if encs:
            variants.append(encs)
        else:
            n_vides += 1
    print(f"[données] {len(variants)} problèmes | représentants: "
          f"{sum(len(v) for v in variants) / len(variants):.2f}/problème | écartés {n_vides}",
          flush=True)

    # -- plan complet déroulé à l'avance : la coupe et le scheduler en découlent --------
    g = torch.Generator().manual_seed(args.seed)
    plan, cum = [], 0
    for ep in range(args.epochs):
        perm = torch.randperm(len(variants), generator=g).tolist()
        for i in perm:
            ids, lab = variants[i][ep % len(variants[i])]
            plan.append((ids, lab))
            cum += sum(x != IGNORE for x in lab)
            if args.token_budget and cum >= args.token_budget:
                break
        if args.token_budget and cum >= args.token_budget:
            ep_fin = ep + len(plan) % len(variants) / len(variants) if len(plan) % len(variants) \
                else float(ep + 1)
            break
    else:
        ep_fin = float(args.epochs)
    print(f"[plan] {len(plan)} exemples | TOKENS SUPERVISÉS={cum} "
          f"(budget {args.token_budget or 'aucun'}) | époques effectives {ep_fin:.2f}", flush=True)

    ids0, lab0 = plan[0]
    vus = tok.decode([i for i, l in zip(ids0, lab0) if l != IGNORE], skip_special_tokens=False)
    print(f"[masque] supervisé(ex.0) finit par {vus[-60:]!r}", flush=True)

    model = AutoModelForCausalLM.from_pretrained(args.model, dtype=torch.float32).to(device)
    model.train()
    mb_total = math.ceil(len(plan) / args.bs)
    n_steps = math.ceil(mb_total / args.accum)
    opt = AdamW(model.parameters(), lr=args.lr)
    sched = get_cosine_schedule_with_warmup(opt, round(0.03 * n_steps), n_steps)
    pad_id = tok.pad_token_id
    print(f"[env] device={device} | fp32 + autocast bf16 | batch effectif={args.bs * args.accum} "
          f"| pas prévus={n_steps}", flush=True)

    losses, buf, g_mb, t0 = [], [], 0, time.monotonic()
    for k in range(0, len(plan), args.bs):
        batch = collate(plan[k: k + args.bs], pad_id, device)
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
                print(f"  pas {len(losses)}/{n_steps} | loss {losses[-1]:.4f} | {el:.0f}s",
                      flush=True)

    out = pathlib.Path(args.out)
    model.save_pretrained(out)
    tok.save_pretrained(out)
    stats = {"n_problemes": len(variants), "n_exemples_plan": len(plan),
             "tokens_supervises": cum, "epoques_effectives": round(ep_fin, 3),
             "n_pas_optim": len(losses), "loss_initiale": round(losses[0], 4),
             "loss_finale": round(losses[-1], 4), "args": vars(args)}
    (out / "train_stats.json").write_text(json.dumps(stats, indent=2) + "\n")
    print(f"\n[fini] {out} | TOKENS SUPERVISÉS={cum} | pas={len(losses)} "
          f"| loss {losses[0]:.4f} -> {losses[-1]:.4f}")


if __name__ == "__main__":
    main()
