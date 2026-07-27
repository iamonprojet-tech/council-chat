"""Harnais HumanEval+ par LOTS (GPU) — même sémantique que `eval_he.py`, génération groupée.

`eval_he.py` est validé à 99,4% sur les solutions canoniques : sa sémantique (INSTRUCTION,
choix chat/complétion, mode `--canonical`) est reprise telle quelle ; INSTRUCTION est importée.
Le seul changement est la génération : un lot au lieu d'un item, donc padding À GAUCHE — c'est
la seule façon d'avoir une longueur de prompt commune, et donc une découpe `gen[:, n_prompt:]`
valable pour toutes les lignes du lot malgré des arrêts à des instants différents.

`extract_code` est réécrit ici plutôt qu'importé : celui d'eval_he.py ne reconnaît que
l'étiquette « python » et rend la chaîne VIDE sur un bloc fermé étiqueté ```py / ```Python /
```python3 (vérifié). Ce zéro est silencieux et unilatéral — un checkpoint dont le SFT a fait
dériver l'étiquette perdrait des problèmes que la baseline garde, ce qui fausserait le verrou
secondaire (seuil : 2 problèmes sur 164). Le mode `--canonical` n'appelle jamais `extract_code`,
donc la validation à 99,4% ne couvrait pas cette fonction.

Ajout : `--results-to-perproblem` convertit un `*_eval_results.json` d'EvalPlus en JSONL
apparié (id, base, plus), matière première du test de McNemar du VERROU 0.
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

from eval_he import INSTRUCTION

# Ouverture de bloc, étiquette de langue quelconque (```, ```python, ```py, ```Python...).
OPEN_RE = re.compile(r"```[^\n]*\n")


def extract_code(raw: str, prompt: str, chat_mode: bool) -> str:
    """En chat, le code est dans un bloc ```. En complétion, la sortie EST la suite du prompt.
    Bloc non fermé (génération coupée par --max-new) : on prend tout ce qui suit l'ouverture."""
    if not chat_mode:
        return prompt + raw
    m = OPEN_RE.search(raw)
    if not m:
        return raw
    tail = raw[m.end():]
    fin = tail.find("```")
    return tail if fin < 0 else tail[:fin]


def to_perproblem(results: pathlib.Path, out: pathlib.Path) -> None:
    """EvalPlus range ses verdicts dans {"eval": {task_id: [record, ...]}}, un record par
    échantillon ; en greedy il n'y en a qu'un. Les champs de vérité sont `base_status` et
    `plus_status`, valant "pass" ou "fail"."""
    ev = json.loads(results.read_text())["eval"]
    rows = [{"id": tid,
             "base": int(ev[tid][0]["base_status"] == "pass"),
             "plus": int(ev[tid][0]["plus_status"] == "pass")}
            for tid in sorted(ev, key=lambda t: int(t.split("/")[1]))]
    with out.open("w") as w:
        for r in rows:
            w.write(json.dumps(r) + "\n")
    print(f"[perproblem] {len(rows)} problèmes -> {out} | "
          f"base={sum(r['base'] for r in rows)} plus={sum(r['plus'] for r in rows)}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model")
    ap.add_argument("--out", required=True)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--bs", type=int, default=32)
    ap.add_argument("--max-new", type=int, default=512)
    ap.add_argument("--canonical", action="store_true",
                    help="n'appelle aucun modèle : écrit les solutions de référence (valide le harnais)")
    ap.add_argument("--results-to-perproblem",
                    help="convertit un *_eval_results.json d'EvalPlus en JSONL {id, base, plus}")
    args = ap.parse_args()

    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)

    if args.results_to_perproblem:
        to_perproblem(pathlib.Path(args.results_to_perproblem), out)
        return

    # EvalPlus recharge SILENCIEUSEMENT `<samples>_eval_results.json` s'il existe, sans vérifier
    # que les échantillons ont changé (vérifié : les 164 solutions canoniques remplacées par
    # `pass` ressortent quand même à 0,994). Réécrire des échantillons par-dessus des verdicts
    # périmés, c'est mesurer le bras précédent. On refuse au lieu de laisser passer.
    perimes = pathlib.Path(str(out).replace(".jsonl", "_eval_results.json"))
    if perimes.exists():
        raise SystemExit(f"verdicts périmés : {perimes}\nEvalPlus les rejouerait au lieu "
                         f"d'évaluer les nouveaux échantillons. Change de --out, ou efface "
                         f"ce fichier si tu veux vraiment réévaluer.")

    problems = get_human_eval_plus()
    task_ids = list(problems)
    if args.limit:
        task_ids = task_ids[: args.limit]

    if args.canonical:
        with out.open("w") as w:
            for tid in task_ids:
                p = problems[tid]
                w.write(json.dumps({"task_id": tid,
                                    "solution": p["prompt"] + p["canonical_solution"]}) + "\n")
        print(f"[canonical] {len(task_ids)} solutions de référence écrites dans {out}")
        return

    device = "cuda" if torch.cuda.is_available() else "cpu"
    dtype = torch.bfloat16 if device == "cuda" else torch.float32
    tok = AutoTokenizer.from_pretrained(args.model)
    # Padding à gauche : sinon le prompt de chaque ligne finit à un offset différent et la
    # découpe du prompt devient fausse (silencieusement).
    tok.padding_side = "left"
    if tok.pad_token_id is None:
        tok.pad_token = tok.eos_token
    model = AutoModelForCausalLM.from_pretrained(args.model, dtype=dtype).to(device)
    model.eval()
    chat_mode = tok.chat_template is not None
    print(f"[{args.model}] device={device} dtype={dtype} bs={args.bs} "
          f"chat_template={'OUI' if chat_mode else 'NON'} "
          f"=> régime {'instruct/chat' if chat_mode else 'base/complétion'}", flush=True)

    t0 = time.monotonic()
    done = 0
    with out.open("w") as w:
        for start in range(0, len(task_ids), args.bs):
            batch = task_ids[start: start + args.bs]
            prompts = [problems[tid]["prompt"] for tid in batch]
            if chat_mode:
                texts = [tok.apply_chat_template(
                    [{"role": "user", "content": INSTRUCTION + p}],
                    tokenize=False, add_generation_prompt=True) for p in prompts]
            else:
                texts = prompts
            enc = tok(texts, return_tensors="pt", padding=True).to(device)
            with torch.no_grad():
                gen = model.generate(**enc, max_new_tokens=args.max_new, do_sample=False,
                                     pad_token_id=tok.pad_token_id)
            # Grâce au padding à gauche, la même colonne borne le prompt pour tout le lot.
            # `skip_special_tokens` évacue pad et EOS, donc aucun caractère parasite.
            raws = tok.batch_decode(gen[:, enc["input_ids"].shape[1]:], skip_special_tokens=True)
            for tid, prompt, raw in zip(batch, prompts, raws):
                w.write(json.dumps({"task_id": tid,
                                    "solution": extract_code(raw, prompt, chat_mode)}) + "\n")
            w.flush()
            done += len(batch)
            el = time.monotonic() - t0
            print(f"  {done}/{len(task_ids)} | {el:.0f}s | {el / done:.1f}s/item | "
                  f"ETA {(len(task_ids) - done) * el / done / 60:.0f}min", flush=True)

    print(f"[fini] {len(task_ids)} générations dans {out}")


if __name__ == "__main__":
    main()
