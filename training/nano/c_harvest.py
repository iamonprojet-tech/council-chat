"""Récolte on-policy : ce que l'élève produit VRAIMENT, et où il échoue vraiment.

C'est l'étape 1-2 du pilote C. L'élève génère en greedy sur MBPP (974 problèmes,
anglais, 3 assertions chacun), puis l'interpréteur — pas un juge — classe chaque
sortie. Rien d'autre ne décide de ce qui est un échec.

Pourquoi MBPP et pas le corpus `teach` du projet : `teach` est en FRANÇAIS, or
HumanEval+ est anglais et le projet a déjà mesuré qu'une consigne française déprime
la mesure. Les deux bras seraient handicapés à l'identique, mais un échec du gate
deviendrait ininterprétable — on ne saurait pas distinguer « l'on-policy ne marche
pas » de « on a entraîné en français et évalué en anglais ».

MBPP est donc le banc d'ENTRAÎNEMENT. Il ne sera JAMAIS évalué : MBPP+ en dérive,
donc l'évaluation externe se fait sur HumanEval+ et CRUXEval-O, tous deux intacts.

Le verdict d'exécution tourne en sous-processus : on exécute du code produit par un
modèle, jamais dans le processus principal.
"""

from __future__ import annotations

import argparse
import json
import os
import pathlib
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import torch
from datasets import load_dataset
from transformers import AutoModelForCausalLM, AutoTokenizer

# Anglais, et les assertions sont données : c'est le protocole MBPP standard, elles
# portent la signature attendue (nom de fonction, arité). Sans elles la tâche est
# sous-spécifiée et l'échec ne veut plus rien dire.
INSTRUCTION = (
    "You are an expert Python programmer. Write a Python function for this task:\n\n"
    "{text}\n\nYour code must pass these tests:\n\n{tests}\n\n"
    "Reply with a single ```python code block containing the complete function, "
    "imports included. No text outside the block."
)

FENCE_RE = re.compile(r"```(?:python)?\s*\n(.*?)```", re.S)

RUNNER = r"""
import sys, json
src, setup, asserts = json.loads(sys.stdin.read())
ns = {}
try:
    code = compile(src, "<gen>", "exec")
except SyntaxError as e:
    print(json.dumps({"status": "syntax", "detail": f"{type(e).__name__}: {e}", "n_ok": 0}))
    sys.exit()
try:
    exec(code, ns)
    if setup:
        exec(setup, ns)
except BaseException as e:
    print(json.dumps({"status": "exception_import", "detail": f"{type(e).__name__}: {e}", "n_ok": 0}))
    sys.exit()
n_ok, first = 0, None
for a in asserts:
    try:
        exec(a, ns)
        n_ok += 1
    except AssertionError:
        if first is None:
            first = ("assertion", f"echoue: {a[:200]}")
    except BaseException as e:
        if first is None:
            first = ("exception", f"{type(e).__name__}: {e}")
status, detail = ("pass", "") if first is None else first
print(json.dumps({"status": status, "detail": detail, "n_ok": n_ok}))
"""


def extract_code(raw: str) -> str:
    """Même logique que eval_he.extract_code : `lstrip` retire un ENSEMBLE de
    caractères et non un préfixe, piège qui a déjà invalidé une mesure du projet."""
    m = FENCE_RE.search(raw)
    if m:
        return m.group(1)
    if "```" in raw:
        tail = raw.split("```")[-1]
        if tail.startswith("python"):
            tail = tail[len("python"):]
        return tail.lstrip("\n")
    return raw


def verdict(job: tuple) -> dict:
    src, setup, asserts = job
    try:
        r = subprocess.run([sys.executable, "-c", RUNNER], input=json.dumps([src, setup, asserts]),
                           capture_output=True, text=True, timeout=15)
        return json.loads(r.stdout.strip().splitlines()[-1])
    except (subprocess.TimeoutExpired, ValueError, IndexError, json.JSONDecodeError):
        return {"status": "timeout", "detail": "", "n_ok": 0}


def generate(model_path: str, prompts: list[str], bs: int, max_new: int) -> list[str]:
    tok = AutoTokenizer.from_pretrained(model_path)
    tok.padding_side = "left"
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    model = AutoModelForCausalLM.from_pretrained(
        model_path, dtype=torch.bfloat16 if dev == "cuda" else torch.float32).to(dev)
    model.eval()
    print(f"[{model_path}] device={dev} bs={bs}", flush=True)

    outs, t0 = [], time.monotonic()
    for i in range(0, len(prompts), bs):
        chunk = [tok.apply_chat_template([{"role": "user", "content": p}],
                                         tokenize=False, add_generation_prompt=True)
                 for p in prompts[i: i + bs]]
        enc = tok(chunk, return_tensors="pt", padding=True).to(dev)
        with torch.no_grad():
            g = model.generate(**enc, max_new_tokens=max_new, do_sample=False,
                               pad_token_id=tok.pad_token_id)
        outs += tok.batch_decode(g[:, enc["input_ids"].shape[1]:], skip_special_tokens=True)
        el = time.monotonic() - t0
        print(f"  {len(outs)}/{len(prompts)} | {el:.0f}s", flush=True)
    return outs


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--bs", type=int, default=64)
    ap.add_argument("--max-new", type=int, default=512)
    args = ap.parse_args()

    ds = load_dataset("google-research-datasets/mbpp", "full")
    docs = [d for split in ["train", "test", "validation", "prompt"] for d in ds[split]]
    docs.sort(key=lambda d: d["task_id"])
    if args.limit:
        docs = docs[: args.limit]

    prompts = [INSTRUCTION.format(text=d["text"], tests="\n".join(d["test_list"])) for d in docs]
    raws = generate(args.model, prompts, args.bs, args.max_new)
    codes = [extract_code(r) for r in raws]

    # Plafonné : un worker = un sous-processus, et l'hôte GPU a 256 cœurs — à 256 en
    # parallèle on épuise les descripteurs de fichiers (OSError 24, mesuré).
    with ThreadPoolExecutor(max_workers=min(32, os.cpu_count() or 8)) as pool:
        res = list(pool.map(verdict, [(c, d["test_setup_code"], d["test_list"])
                                      for c, d in zip(codes, docs)]))

    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    counts: dict = {}
    with out.open("w") as w:
        for d, p, raw, code, v in zip(docs, prompts, raws, codes, res):
            counts[v["status"]] = counts.get(v["status"], 0) + 1
            w.write(json.dumps({
                "task_id": d["task_id"], "text": d["text"], "tests": d["test_list"],
                "setup": d["test_setup_code"], "prompt": p, "gen_raw": raw, "gen_code": code,
                "status": v["status"], "detail": v["detail"], "n_ok": v["n_ok"],
                "n_tests": len(d["test_list"]), "ref": d["code"]}) + "\n")

    n = len(docs)
    ok = counts.get("pass", 0)
    print(f"\n[fini] n={n} | REUSSITES={ok} ({100 * ok / n:.1f}%) | ECHECS={n - ok}")
    for k, v in sorted(counts.items(), key=lambda kv: -kv[1]):
        print(f"  {k:18s} {v:4d}  {100 * v / n:5.1f}%")
    near = sum(1 for d, v in zip(docs, res)
               if v["status"] != "pass" and v["n_ok"] >= len(d["test_list"]) - 1)
    print(f"  dont echecs a UNE seule assertion pres : {near}")


if __name__ == "__main__":
    main()
