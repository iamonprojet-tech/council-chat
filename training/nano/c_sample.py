"""Échantillonnage de l'élève + vérification par DIFFÉRENTIEL contre la référence.

C'est la matière première du bras RS-SFT : les propres solutions de l'élève, vérifiées,
donc à coût professeur NUL. Justifié par la mesure pass@k : sur 68 échecs greedy HumanEval,
52 sont résolus au moins une fois sur 100 tirages. La compétence est là ; c'est
l'échantillonnage qui échoue.

Deux niveaux de vérification, et le second est ce qui rend ce fichier meilleur qu'un
simple `assert` :
  1. les 3 assertions MBPP d'origine ;
  2. **test différentiel contre la SOLUTION DE RÉFÉRENCE** sur des entrées dérivées de ces
     assertions par mutation. MBPP livre la référence pour chaque problème : on a donc un
     ORACLE EXACT, ce qui vaut mieux qu'un fuzzing aveugle. Une solution qui passe les 3
     assertions mais diverge de la référence sur une entrée voisine est REJETÉE.
Deux exceptions du même type comptent comme un accord : on compare le comportement, pas
la trace.

Le prompt est celui du protocole OFFICIEL (docstring MBPP + `make_raw_chat_prompt`), pas
un prompt maison : entraîner sur un format et évaluer sur un autre est l'erreur qui a
coûté 31 % de préfixes périmés au premier pilote.
"""

from __future__ import annotations

import argparse
import ast
import json
import os
import pathlib
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import torch
from evalplus.provider.utility import make_raw_chat_prompt
from transformers import AutoModelForCausalLM, AutoTokenizer

INSTRUCTION_PREFIX = ("Please provide a self-contained Python script that solves the "
                      "following problem in a markdown code block:")
RESPONSE_PREFIX = ("Below is a Python script with a self-contained function that solves "
                   "the problem and passes corresponding tests:")

RUNNER = r"""
import sys, json
cand, ref, setup, asserts, calls = json.loads(sys.stdin.read())

def build(src):
    ns = {}
    try:
        exec(compile(src, "<s>", "exec"), ns)
        if setup:
            exec(setup, ns)
        return ns
    except BaseException:
        return None

nc, nr = build(cand), build(ref)
if nc is None:
    print(json.dumps({"asserts": 0, "diff_ok": 0, "diff_n": 0})); sys.exit()

na = 0
for a in asserts:
    try:
        exec(a, dict(nc)); na += 1
    except BaseException:
        pass

def val(ns, expr):
    # eval() volontaire et necessaire : `expr` est un appel f(args) reconstruit par
    # ast.unparse a partir des assertions MBPP (dataset de confiance) avec des litteraux
    # mutes, jamais une entree exterieure. Et de toute facon ce processus exec() deja du
    # code produit par un modele : c'est l'objet meme du fichier. L'isolation est le
    # SOUS-PROCESSUS avec timeout, pas le choix de la primitive.
    try:
        return ("ok", repr(eval(expr, dict(ns))))  # nosemgrep: python.lang.security.audit.eval-detected.eval-detected
    except BaseException as e:
        return ("exc", type(e).__name__)

ok = n = 0
if nr is not None:
    for c in calls:
        a, b = val(nc, c), val(nr, c)
        n += 1
        ok += (a == b)
print(json.dumps({"asserts": na, "diff_ok": ok, "diff_n": n}))
"""


def mutate(v):
    """Entrées voisines d'une entrée connue valide. Volontairement simple et lisible."""
    if isinstance(v, bool):
        return [not v]
    if isinstance(v, int):
        return [v + 1, v - 1, 0, -v]
    if isinstance(v, float):
        return [v + 1.0, 0.0, -v]
    if isinstance(v, str):
        return ["", v + v, v.upper(), v[:-1] if v else "a"]
    if isinstance(v, (list, tuple)):
        t = type(v)
        return [t(), t(list(v)[:1]), t(list(v)[::-1]), t(list(v) + list(v))]
    if isinstance(v, dict):
        return [{}, dict(list(v.items())[:1])]
    return []


def calls_for(asserts: list[str], limit: int = 12) -> list[str]:
    """Depuis chaque assertion, retrouve l'appel f(args) et fabrique des appels voisins."""
    out: list[str] = []
    for a in asserts:
        try:
            node = ast.parse(a).body[0].test
        except (SyntaxError, IndexError, AttributeError):
            continue
        call = node.left if isinstance(node, ast.Compare) else node
        if not isinstance(call, ast.Call):
            continue
        try:
            args = [ast.literal_eval(x) for x in call.args]
        except ValueError:
            continue
        fn = ast.unparse(call.func)
        out.append(ast.unparse(call))
        for i, v in enumerate(args):
            for m in mutate(v):
                new = list(args)
                new[i] = m
                out.append(f"{fn}({', '.join(repr(x) for x in new)})")
    seen, uniq = set(), []
    for c in out:
        if c not in seen:
            seen.add(c)
            uniq.append(c)
    return uniq[:limit]


def check(job) -> dict:
    cand, ref, setup, asserts, calls = job
    try:
        r = subprocess.run([sys.executable, "-c", RUNNER],
                           input=json.dumps([cand, ref, setup, asserts, calls]),
                           capture_output=True, text=True, timeout=25)
        return json.loads(r.stdout.strip().splitlines()[-1])
    except Exception:
        return {"asserts": 0, "diff_ok": 0, "diff_n": 0}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--harvest", required=True)
    ap.add_argument("--ids", nargs="+", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--n", type=int, default=32)
    ap.add_argument("--temperature", type=float, default=0.8)
    ap.add_argument("--bs", type=int, default=8)
    ap.add_argument("--max-new", type=int, default=512)
    ap.add_argument("--gen-only", help="ecrit les generations brutes ici et sort")
    ap.add_argument("--score", help="relit des generations deja sanitizees et note")
    args = ap.parse_args()

    H = {r["task_id"]: r for r in map(json.loads, open(args.harvest))}
    keep = [json.loads(l)["task_id"] for f in args.ids for l in open(f)]
    docs = [H[t] for t in sorted(set(keep)) if t in H]
    tok = AutoTokenizer.from_pretrained(args.model)
    tok.padding_side = "left"
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token
    task = ['"""\n' + d["text"] + "\n" + d["tests"][0] + '\n"""\n' for d in docs]
    prompts = [make_raw_chat_prompt(t, INSTRUCTION_PREFIX, RESPONSE_PREFIX, tok) for t in task]

    if not args.score:
        dev = "cuda" if torch.cuda.is_available() else "cpu"
        model = AutoModelForCausalLM.from_pretrained(
            args.model, dtype=torch.bfloat16 if dev == "cuda" else torch.float32).to(dev)
        model.eval()
        print(f"[gen] {len(docs)} problemes x n={args.n} T={args.temperature} | {dev}", flush=True)
        out = pathlib.Path(args.gen_only or args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        t0 = time.monotonic()
        with out.open("w") as w:
            for i in range(0, len(prompts), args.bs):
                enc = tok(prompts[i: i + args.bs], return_tensors="pt", padding=True,
                          add_special_tokens=False).to(dev)
                kw = ({"do_sample": False} if args.temperature == 0 else
                      {"do_sample": True, "temperature": args.temperature, "top_p": 0.95})
                with torch.no_grad():
                    g = model.generate(**enc, max_new_tokens=args.max_new,
                                       num_return_sequences=args.n,
                                       pad_token_id=tok.pad_token_id, **kw)
                dec = tok.batch_decode(g[:, enc["input_ids"].shape[1]:], skip_special_tokens=True)
                for j, d in enumerate(docs[i: i + args.bs]):
                    for k in range(args.n):
                        w.write(json.dumps({"task_id": d["task_id"],
                                            "solution": dec[j * args.n + k]}) + "\n")
                el = time.monotonic() - t0
                print(f"  {min(i + args.bs, len(prompts))}/{len(prompts)} | {el:.0f}s", flush=True)
        print(f"[fini gen] -> {out}")
        return

    # L'extraction passe par la FONCTION `sanitize` d'evalplus, pas par son CLI : le CLI
    # exige que les task_id appartiennent a un dataset EvalPlus, or nos problemes sont
    # justement ceux qu'on en a EXCLUS. Et une extraction naive « couper au premier ``` »
    # coute ~5 points (mesure : 53,7/49,4 contre 58,5/54,3) — donc on ne la reimplemente pas.
    from evalplus.sanitize import sanitize

    def entrypoint(a: str) -> str | None:
        try:
            node = ast.parse(a).body[0].test
            call = node.left if isinstance(node, ast.Compare) else node
            while isinstance(call, ast.Call) and not isinstance(call.func, ast.Name):
                call = call.args[0] if call.args else call.func
            return call.func.id if isinstance(call, ast.Call) else None
        except Exception:
            return None

    ep = {d["task_id"]: entrypoint(d["tests"][0]) for d in docs}
    gens: dict = {}
    for line in open(args.score):
        r = json.loads(line)
        gens.setdefault(r["task_id"], []).append(
            sanitize(r["solution"], ep.get(r["task_id"])))

    jobs, index = [], []
    for d in docs:
        cs = calls_for(d["tests"])
        for k, s in enumerate(gens.get(d["task_id"], [])):
            jobs.append((s, d["ref"], d["setup"], d["tests"], cs))
            index.append((d["task_id"], k))
    print(f"[score] {len(jobs)} candidats a verifier (differentiel inclus)", flush=True)
    with ThreadPoolExecutor(max_workers=min(32, os.cpu_count() or 8)) as pool:
        res = list(pool.map(check, jobs))

    par: dict = {}
    for (tid, k), v in zip(index, res):
        par.setdefault(tid, []).append((k, v))
    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    n_ass = n_full = 0
    with out.open("w") as w:
        for d in docs:
            tid = d["task_id"]
            good, n_a = [], 0
            for k, v in par.get(tid, []):
                pass_ass = v["asserts"] == len(d["tests"])
                pass_diff = v["diff_n"] == 0 or v["diff_ok"] == v["diff_n"]
                n_ass += pass_ass
                n_a += pass_ass
                n_full += pass_ass and pass_diff
                if pass_ass and pass_diff:
                    good.append(gens[tid][k])
            # n_assert_ok est journalise SEPAREMENT de `verified` : c'est ce qui permet de
            # compter les problemes PERDUS par la seule validation differentielle (>=1
            # candidat passe les assertions, aucun ne passe l'oracle de reference). Sans ce
            # champ on ne peut pas distinguer « jamais resolu » de « resolu en apparence ».
            w.write(json.dumps({"task_id": tid, "text": d["text"], "tests": d["tests"],
                                "prompt": prompts[docs.index(d)], "verified": good,
                                "n_assert_ok": n_a, "n_cand": len(par.get(tid, []))}) + "\n")
    tot = len(jobs)
    print(f"[verifie] {n_ass}/{tot} passent les assertions MBPP ({100 * n_ass / max(tot,1):.1f}%)")
    print(f"[verifie] {n_full}/{tot} passent AUSSI le differentiel ({100 * n_full / max(tot,1):.1f}%)"
          f" — {n_ass - n_full} rejetes par l'oracle de reference")
    cov = sum(1 for line in out.open() if json.loads(line)["verified"])
    print(f"[couverture] {cov}/{len(docs)} problemes ont au moins une solution verifiee")


if __name__ == "__main__":
    main()
