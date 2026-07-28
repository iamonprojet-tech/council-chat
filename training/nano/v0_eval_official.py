"""Protocole EvalPlus OFFICIEL, mais par lots — donc utilisable.

Pourquoi ce fichier existe : `evalplus.codegen --backend hf` ne groupe que les
échantillons d'un MÊME problème. En greedy (n=1) il traite un problème à la fois :
mesuré 17 items en 9 min, soit ~3 h pour une grille de deux modes. Ici la génération
est groupée sur les problèmes (padding à gauche) : 164 items en ~15 s.

Le prompt n'est PAS réimplémenté : `make_raw_chat_prompt` est importée d'evalplus, et
les deux préfixes sont copiés de `evalplus/codegen.py`. Toute divergence serait un bug
de version, pas de recopie. `--compare` prouve l'équivalence contre des échantillons
produits par le vrai `evalplus.codegen`.

Différence CRUCIALE avec le harnais maison du projet (`eval_he.py`) : le protocole
officiel PRÉREMPLIT le tour assistant jusqu'à l'ouverture ```python. Le modèle commence
donc à générer À L'INTÉRIEUR du bloc de code. Le harnais maison, lui, demande un bloc
puis le reparse — ce qui laisse un 0,5B bavarder et rater l'extraction.

La sortie est au format attendu par `evalplus.sanitize` puis `evalplus.evaluate`.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import time

import torch
from evalplus.provider.utility import make_raw_chat_prompt
from transformers import AutoModelForCausalLM, AutoTokenizer

# VERBATIM de evalplus/codegen.py (lignes 176-177). Ne pas « améliorer ».
INSTRUCTION_PREFIX = ("Please provide a self-contained Python script that solves the "
                      "following problem in a markdown code block:")
RESPONSE_PREFIX = ("Below is a Python script with a self-contained function that solves "
                   "the problem and passes corresponding tests:")


def load(dataset: str):
    if dataset == "humaneval":
        from evalplus.data import get_human_eval_plus
        probs = get_human_eval_plus()
    else:
        from evalplus.data import get_mbpp_plus
        probs = get_mbpp_plus()
    return [(tid, p["prompt"]) for tid, p in probs.items()]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--dataset", default="humaneval", choices=["humaneval", "mbpp"])
    ap.add_argument("--out", required=True)
    ap.add_argument("--bs", type=int, default=64)
    ap.add_argument("--max-new", type=int, default=768)
    ap.add_argument("--n", type=int, default=1, help=">1 => echantillonnage, pour pass@k")
    ap.add_argument("--temperature", type=float, default=0.0)
    ap.add_argument("--base-prompt", action="store_true",
                    help="complétion brute, sans gabarit de chat (equivaut a --force_base_prompt)")
    ap.add_argument("--compare", help="jsonl produit par le vrai evalplus.codegen, pour preuve")
    args = ap.parse_args()

    tok = AutoTokenizer.from_pretrained(args.model)
    tok.padding_side = "left"
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token

    items = load(args.dataset)
    prompts = [p if args.base_prompt
               else make_raw_chat_prompt(p, INSTRUCTION_PREFIX, RESPONSE_PREFIX, tok)
               for _, p in items]

    if args.compare:
        ref = {json.loads(l)["task_id"]: json.loads(l) for l in open(args.compare)}
        n_ok = sum(1 for (tid, _), pr in zip(items, prompts)
                   if tid in ref and ref[tid].get("prompt_used", pr) == pr)
        print(f"[compare] {len(ref)} echantillons officiels lus. "
              f"Prompts reconstruits identiques : {n_ok}/{len(ref)} "
              f"(champ absent => non verifiable)")

    dev = "cuda" if torch.cuda.is_available() else "cpu"
    model = AutoModelForCausalLM.from_pretrained(
        args.model, dtype=torch.bfloat16 if dev == "cuda" else torch.float32).to(dev)
    model.eval()
    print(f"[{args.model}] {args.dataset} | {'base/completion' if args.base_prompt else 'chat officiel'}"
          f" | n={args.n} T={args.temperature} | device={dev}", flush=True)

    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    t0 = time.monotonic()
    with out.open("w") as w:
        for i in range(0, len(prompts), args.bs):
            chunk = prompts[i: i + args.bs]
            enc = tok(chunk, return_tensors="pt", padding=True, add_special_tokens=False).to(dev)
            kw = ({"do_sample": False} if args.temperature == 0
                  else {"do_sample": True, "temperature": args.temperature, "top_p": 0.95})
            with torch.no_grad():
                g = model.generate(**enc, max_new_tokens=args.max_new,
                                   num_return_sequences=args.n,
                                   pad_token_id=tok.pad_token_id, **kw)
            dec = tok.batch_decode(g[:, enc["input_ids"].shape[1]:], skip_special_tokens=True)
            for j, (tid, _) in enumerate(items[i: i + args.bs]):
                for k in range(args.n):
                    w.write(json.dumps({"task_id": tid,
                                        "solution": dec[j * args.n + k]}) + "\n")
            el = time.monotonic() - t0
            print(f"  {min(i + args.bs, len(prompts))}/{len(prompts)} | {el:.0f}s", flush=True)

    print(f"[fini] {len(items) * args.n} echantillons -> {out}")


if __name__ == "__main__":
    main()
