"""Nettoyage C-DAgger sur la queue finale — PILOTE_C_PREREG.md §Nettoyage + amendement e).

Une correction n'entre dans HYBRID que si TOUTES ces portes passent :
  q. son problème est dans la queue finale ZERO-HIT-100 (donc TRAIN, donc hors SEALED) ;
  1. le greedy REGÉNÉRÉ sous le protocole officiel échoue encore les assertions MBPP ;
  2. le préfixe récolté reste compatible : greedy officiel == code élève de la récolte ;
  3. la correction repasse assertions MBPP + adversariales survivantes (porte 0 de
     c_build : filtrées par la référence) + différentiel contre la référence.
Les exemples périmés sont SUPPRIMÉS, jamais dupliqués pour remplir le budget.
"""

from __future__ import annotations

import argparse
import ast
import json
import pathlib
from concurrent.futures import ThreadPoolExecutor

from c_build import run
from c_sample import calls_for, check
from evalplus.sanitize import sanitize


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--harvest", required=True)
    ap.add_argument("--fix", required=True)
    ap.add_argument("--adv", required=True)
    ap.add_argument("--queue", required=True, help="task_id de la queue finale ZERO-HIT-100")
    ap.add_argument("--sealed-ids", required=True)
    ap.add_argument("--greedy-raw", required=True, help="sortie --gen-only du greedy officiel")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    H = {r["task_id"]: r for r in map(json.loads, open(args.harvest))}
    F = {r["task_id"]: r for r in map(json.loads, open(args.fix))}
    A = {r["task_id"]: r for r in map(json.loads, open(args.adv))}
    queue = [json.loads(l)["task_id"] for l in open(args.queue)]
    sealed = {json.loads(l)["task_id"] for l in open(args.sealed_ids)}
    assert not set(queue) & sealed, "la queue contient des problèmes SEALED — populations corrompues"

    greedy = {}
    for line in open(args.greedy_raw):
        r = json.loads(line)
        greedy.setdefault(r["task_id"], r["solution"])

    ids = [t for t in queue if t in F and t in A and t in greedy]
    print(f"[entrée] queue finale {len(queue)} | avec correction+adv : {len(ids)}")

    pool = ThreadPoolExecutor(max_workers=32)
    san = {t: sanitize(greedy[t]) for t in ids}

    # porte 1 — le greedy officiel échoue encore les assertions MBPP
    g_ok = list(pool.map(run, [(san[t], H[t]["setup"], H[t]["tests"]) for t in ids]))
    still = [t for t, ok in zip(ids, g_ok) if not all(ok)]
    print(f"[porte 1] échouent encore en greedy officiel : {len(still)}/{len(ids)}")

    # porte 2 — le préfixe récolté correspond à la sortie officielle actuelle.
    # Égalité d'AST, pas de chaînes : la récolte (extract_code) et le protocole officiel
    # (sanitize) formatent différemment un code identique, or ce que le diagnostic décrit
    # est le code, pas sa mise en page.
    def same_code(a: str, b: str) -> bool:
        try:
            return ast.dump(ast.parse(a)) == ast.dump(ast.parse(b))
        except SyntaxError:
            return a.strip() == b.strip()

    compat = [t for t in still if same_code(san[t], H[t]["gen_code"])]
    print(f"[porte 2] préfixe compatible (greedy officiel == récolte, AST) : {len(compat)}/{len(still)}")

    # porte 3 — revalidation complète de la correction
    ref_ok = list(pool.map(run, [(H[t]["ref"], H[t]["setup"], A[t]["adv"]) for t in compat]))
    surv = {t: [a for a, k in zip(A[t]["adv"], ok) if k] for t, ok in zip(compat, ref_ok)}
    mbpp_ok = list(pool.map(run, [(F[t]["fix"], H[t]["setup"], H[t]["tests"]) for t in compat]))
    adv_ok = list(pool.map(run, [(F[t]["fix"], H[t]["setup"], surv[t]) for t in compat]))
    diff = list(pool.map(check, [(F[t]["fix"], H[t]["ref"], H[t]["setup"], H[t]["tests"],
                                  calls_for(H[t]["tests"])) for t in compat]))
    kept = []
    for t, m, a, d in zip(compat, mbpp_ok, adv_ok, diff):
        if all(m) and (not surv[t] or all(a)) and (d["diff_n"] == 0 or d["diff_ok"] == d["diff_n"]):
            kept.append(t)
    print(f"[porte 3] correction revalidée (MBPP + adv + différentiel) : {len(kept)}/{len(compat)}")

    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w") as w:
        for t in kept:
            w.write(json.dumps({"task_id": t, "text": H[t]["text"], "tests": H[t]["tests"],
                                "setup": H[t]["setup"], "bad": san[t],
                                "diagnostic": F[t]["diagnostic"], "fix": F[t]["fix"]}) + "\n")
    print(f"[sortie] {len(kept)} corrections C-DAgger propres -> {out}")


if __name__ == "__main__":
    main()
