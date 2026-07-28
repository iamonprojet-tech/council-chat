"""Cascade de validation des corrections, puis construction des jeux A et C.

Étape 4-5 du pilote. L'interpréteur arbitre, jamais un modèle.

Porte 0 — FILTRER LE JUGE. Les assertions adversariales de codex sont d'abord passées
sur la SOLUTION DE RÉFÉRENCE MBPP. Toute assertion que la référence ne satisfait pas est
FAUSSE et jetée. Sans ce filtre, un test erroné du prof rejette une correction juste ;
or le projet a déjà mesuré que les faux négatifs de harnais dégradent plus vite que les
faux positifs. C'est la porte la plus importante du fichier.

Portes 1-4 sur la correction de claude :
  1. elle passe les 3 assertions MBPP d'origine ;
  2. elle passe les assertions adversariales SURVIVANTES ;
  3. elle est plus locale qu'une réécriture (similarité de tokens avec le code de l'élève) ;
  4. elle diffère réellement du code de l'élève.

Deux jeux sont produits, sur les MÊMES problèmes :
  C = préfixe fautif de l'élève (dans le prompt) + diagnostic court + correction ;
  A = énoncé seul + solution complète (hors-politique), le comparateur à budget égal.

Réserve écrite d'avance : un patch qui passe ne prouve QUE la suffisance sur ces suites,
pas la cause racine. Et le conditionnement de C est on-policy, mais sa CIBLE reste écrite
par le professeur — ce n'est pas de l'on-policy au sens strict, c'est du DAgger.
"""

from __future__ import annotations

import argparse
import collections
import difflib
import json
import pathlib
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

MIN_LOCALITY = 0.30   # en deçà, la « correction » est une réécriture

RUNNER = r"""
import sys, json
src, setup, asserts = json.loads(sys.stdin.read())
ns = {}
try:
    exec(compile(src, "<c>", "exec"), ns)
    if setup:
        exec(setup, ns)
except BaseException:
    print(json.dumps([0] * len(asserts))); sys.exit()
out = []
for a in asserts:
    try:
        exec(a, ns); out.append(1)
    except BaseException:
        out.append(0)
print(json.dumps(out))
"""

PROMPT_C = """You are an expert Python programmer. Write a Python function for this task:

{text}

Your code must pass these tests:

{tests}

Here is a first attempt that is WRONG:

```python
{bad}
```

Explain the bug in one sentence, then give the corrected function."""

TARGET_C = """{diag}

```python
{fix}
```"""

PROMPT_A = """You are an expert Python programmer. Write a Python function for this task:

{text}

Your code must pass these tests:

{tests}

Reply with a single ```python code block containing the complete function."""

TARGET_A = """```python
{fix}
```"""


def run(job) -> list[int]:
    src, setup, asserts = job
    if not asserts:
        return []
    try:
        r = subprocess.run([sys.executable, "-c", RUNNER], input=json.dumps([src, setup, asserts]),
                           capture_output=True, text=True, timeout=20)
        return json.loads(r.stdout.strip().splitlines()[-1])
    except Exception:
        return [0] * len(asserts)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--harvest", required=True)
    ap.add_argument("--fix", required=True)
    ap.add_argument("--adv", required=True)
    ap.add_argument("--out-c", required=True)
    ap.add_argument("--out-a", required=True)
    args = ap.parse_args()

    H = {r["task_id"]: r for r in map(json.loads, open(args.harvest))}
    F = {r["task_id"]: r for r in map(json.loads, open(args.fix))}
    A = {r["task_id"]: r for r in map(json.loads, open(args.adv))}
    ids = [t for t in F if t in A and t in H]
    print(f"[entree] {len(ids)} items avec correction ET tests adversariaux")

    pool = ThreadPoolExecutor(max_workers=32)

    # Porte 0 : la reference MBPP filtre les assertions adversariales fausses.
    ref_ok = list(pool.map(run, [(H[t]["ref"], H[t]["setup"], A[t]["adv"]) for t in ids]))
    surv = {t: [a for a, k in zip(A[t]["adv"], ok) if k] for t, ok in zip(ids, ref_ok)}
    n_adv = sum(len(A[t]["adv"]) for t in ids)
    n_surv = sum(len(v) for v in surv.values())
    print(f"[porte 0] assertions adversariales : {n_adv} produites, {n_surv} survivent au "
          f"filtre par la reference ({100 * n_surv / max(n_adv, 1):.1f}%) — "
          f"{n_adv - n_surv} etaient FAUSSES")

    mbpp_ok = list(pool.map(run, [(F[t]["fix"], H[t]["setup"], H[t]["tests"]) for t in ids]))
    adv_ok = list(pool.map(run, [(F[t]["fix"], H[t]["setup"], surv[t]) for t in ids]))

    kept, why = [], collections.Counter()
    for t, m, a in zip(ids, mbpp_ok, adv_ok):
        fix = F[t]["fix"]
        loc = difflib.SequenceMatcher(None, H[t]["gen_code"].split(), fix.split()).ratio()
        if not fix:
            why["correction vide"] += 1
        elif not m or not all(m):
            why["echoue les tests MBPP"] += 1
        elif surv[t] and not all(a):
            why["echoue les tests adversariaux"] += 1
        elif loc < MIN_LOCALITY:
            why["reecriture (pas un patch)"] += 1
        elif fix.strip() == H[t]["gen_code"].strip():
            why["identique au code eleve"] += 1
        else:
            kept.append((t, loc))
    print(f"[portes 1-4] CONSERVEES {len(kept)}/{len(ids)} ({100 * len(kept) / len(ids):.1f}%)")
    for k, v in why.most_common():
        print(f"    rejet — {k:32s} {v}")
    if kept:
        locs = sorted(l for _, l in kept)
        print(f"    localite conservee : mediane {locs[len(locs) // 2]:.2f} "
              f"(1,0 = identique, 0,0 = reecrit)")

    pc, pa = pathlib.Path(args.out_c), pathlib.Path(args.out_a)
    for p in (pc, pa):
        p.parent.mkdir(parents=True, exist_ok=True)
    with pc.open("w") as wc, pa.open("w") as wa:
        for t, _ in kept:
            h, f = H[t], F[t]
            tests = "\n".join(h["tests"])
            wc.write(json.dumps({
                "task_id": t,
                "prompt": PROMPT_C.format(text=h["text"], tests=tests, bad=h["gen_code"][:2000]),
                "target": TARGET_C.format(diag=f["diagnostic"], fix=f["fix"])}) + "\n")
            wa.write(json.dumps({
                "task_id": t,
                "prompt": PROMPT_A.format(text=h["text"], tests=tests),
                "target": TARGET_A.format(fix=f["fix"])}) + "\n")
    print(f"[sortie] C -> {pc}\n         A -> {pa}\n"
          f"  memes {len(kept)} problemes des deux cotes ; seuls le prompt et la cible different")


if __name__ == "__main__":
    main()
