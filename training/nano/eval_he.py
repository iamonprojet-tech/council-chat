"""Harnais HumanEval / HumanEval+ : génère, puis délègue le verdict à evalplus.

Discipline imposée par le projet : le harnais est validé AVANT de mesurer un modèle, en lui
faisant évaluer les solutions canoniques (`--canonical`). S'il ne rend pas ~100%, aucun
chiffre de modèle produit par ce fichier n'a de valeur.

Deux régimes de prompt, car ils ne sont pas interchangeables :
  - instruct : gabarit de chat, le modèle rend un bloc de code complet ;
  - base     : complétion brute du prompt HumanEval, pas de gabarit.
Le mode est déduit de la présence d'un chat_template, et affiché — jamais devinné en silence.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import time

import torch
from evalplus.data import get_human_eval_plus
from transformers import AutoModelForCausalLM, AutoTokenizer

# En anglais volontairement : HumanEval est un benchmark anglais et une consigne en français
# décale la distribution du prompt, donc déprime la baseline et invalide la comparaison
# avec les chiffres publiés.
INSTRUCTION = (
    "Complete the following Python function. Reply with a single ```python code block "
    "containing the complete function, imports included. No text outside the block.\n\n"
)

FENCE_RE = re.compile(r"```(?:python)?\s*\n(.*?)```", re.S)


def extract_code(raw: str, prompt: str, chat_mode: bool) -> str:
    """En chat, le code est dans un bloc ```. En complétion, la sortie EST la suite du prompt."""
    if not chat_mode:
        return prompt + raw
    m = FENCE_RE.search(raw)
    if m:
        return m.group(1)
    # Bloc non fermé : on prend tout ce qui suit l'ouverture. Attention, `lstrip` retire un
    # ENSEMBLE de caractères et non un préfixe : lstrip("python\n") transforme "print(x)"
    # en "rint(x)". On retire donc le marqueur de langue explicitement.
    if "```" in raw:
        tail = raw.split("```")[-1]
        if tail.startswith("python"):
            tail = tail[len("python"):]
        return tail.lstrip("\n")
    return raw


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model")
    ap.add_argument("--out", required=True)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--max-new", type=int, default=512)
    ap.add_argument("--canonical", action="store_true",
                    help="n'appelle aucun modèle : écrit les solutions de référence (valide le harnais)")
    args = ap.parse_args()

    problems = get_human_eval_plus()
    task_ids = list(problems)
    if args.limit:
        task_ids = task_ids[: args.limit]

    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)

    if args.canonical:
        with out.open("w") as w:
            for tid in task_ids:
                p = problems[tid]
                w.write(json.dumps({"task_id": tid,
                                    "solution": p["prompt"] + p["canonical_solution"]}) + "\n")
        print(f"[canonical] {len(task_ids)} solutions de référence écrites dans {out}")
        return

    tok = AutoTokenizer.from_pretrained(args.model)
    model = AutoModelForCausalLM.from_pretrained(args.model, dtype=torch.float32)
    model.eval()
    chat_mode = tok.chat_template is not None
    print(f"[{args.model}] chat_template={'OUI' if chat_mode else 'NON'} "
          f"=> régime {'instruct/chat' if chat_mode else 'base/complétion'}", flush=True)

    t0 = time.monotonic()
    with out.open("w") as w:
        for i, tid in enumerate(task_ids):
            prompt = problems[tid]["prompt"]
            if chat_mode:
                text = tok.apply_chat_template(
                    [{"role": "user", "content": INSTRUCTION + prompt}],
                    tokenize=False, add_generation_prompt=True)
            else:
                text = prompt
            ids = tok(text, return_tensors="pt")
            with torch.no_grad():
                gen = model.generate(**ids, max_new_tokens=args.max_new, do_sample=False,
                                     pad_token_id=tok.pad_token_id or tok.eos_token_id)
            raw = tok.decode(gen[0][ids["input_ids"].shape[1]:], skip_special_tokens=True)
            w.write(json.dumps({"task_id": tid,
                                "solution": extract_code(raw, prompt, chat_mode)}) + "\n")
            w.flush()
            el = time.monotonic() - t0
            print(f"  {i + 1}/{len(task_ids)} {tid} | {el:.0f}s | "
                  f"{el / (i + 1):.1f}s/item | ETA {(len(task_ids) - i - 1) * el / (i + 1) / 60:.0f}min",
                  flush=True)

    print(f"[fini] {len(task_ids)} générations dans {out}")


if __name__ == "__main__":
    main()
