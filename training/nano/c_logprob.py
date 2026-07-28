"""Log-probabilité sous BASE de chaque candidat représentant (amendement d).

Le positif principal d'un problème = la solution vérifiée la plus probable sous BASE :
plus facile à ramener vers l'argmax qu'une solution correcte rare. L'encodage est celui
de l'entraînement (encode de v0_sft), donc la log-prob mesurée est exactement celle des
tokens qui porteront la loss.
"""

from __future__ import annotations

import argparse
import json
import pathlib

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer

from v0_sft import IGNORE, encode


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cands", required=True, help="jsonl {task_id, cand_id, prompt, target}")
    ap.add_argument("--model", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--bs", type=int, default=16)
    ap.add_argument("--max-len", type=int, default=768)
    args = ap.parse_args()

    rows = [json.loads(l) for l in open(args.cands)]
    tok = AutoTokenizer.from_pretrained(args.model)
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    model = AutoModelForCausalLM.from_pretrained(
        args.model, dtype=torch.bfloat16 if dev == "cuda" else torch.float32).to(dev)
    model.eval()

    enc = [encode(tok, r["prompt"], r["target"], args.max_len) for r in rows]
    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w") as w, torch.no_grad():
        for i in range(0, len(rows), args.bs):
            chunk = enc[i: i + args.bs]
            n = max(len(ids) for ids, _, _ in chunk)
            ids = torch.tensor([c[0] + [tok.pad_token_id or tok.eos_token_id] * (n - len(c[0]))
                                for c in chunk], device=dev)
            att = torch.tensor([[1] * len(c[0]) + [0] * (n - len(c[0])) for c in chunk], device=dev)
            logits = model(input_ids=ids, attention_mask=att).logits.float()
            lp = torch.log_softmax(logits, -1)
            for j, (cids, lab, _) in enumerate(chunk):
                s, m = 0.0, 0
                for pos in range(1, len(cids)):
                    if lab[pos] != IGNORE:
                        s += lp[j, pos - 1, cids[pos]].item()
                        m += 1
                w.write(json.dumps({"task_id": rows[i + j]["task_id"],
                                    "cand_id": rows[i + j]["cand_id"],
                                    "logprob": s, "n_tok": m}) + "\n")
            if (i // args.bs) % 10 == 0:
                print(f"  {min(i + args.bs, len(rows))}/{len(rows)}", flush=True)
    print(f"[fini] -> {out}")


if __name__ == "__main__":
    main()
