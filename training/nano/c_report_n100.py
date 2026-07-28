"""Rapport de la notation n=100 — confrontation à la prédiction PRÉ-ENREGISTRÉE.

Prédiction (PILOTE_C_PREREG.md, amendement 1a, écrite AVANT la mesure) :
couverture des 304 échecs greedy à n=100 = 35-37 %, soit 107-114 récupérés
(gain 21-28 sur les 218), queue C-DAgger finale 190-197.

Vocabulaire : un problème sans succès vérifié est ZERO-HIT-100 — aucun succès
SOUS CETTE POLITIQUE (T=0,8, protocole officiel, validation différentielle).
Jamais « queue de capacité ». Conclusion économique, pas théorique.

Dénominateurs : les 86 récupérés aux tirages 1-32 n'ont que 32 tirages ; les
218 de la queue en ont 100. Les deux groupes ne sont JAMAIS mélangés.
"""

from __future__ import annotations

import argparse
import ast
import json
import statistics


def load(path: str) -> list[dict]:
    return [json.loads(l) for l in open(path)]


def signature(src: str) -> tuple:
    """Copie exacte de c_splits.signature — famille = primitives de la référence."""
    try:
        tree = ast.parse(src)
    except SyntaxError:
        return ("<illisible>",)
    ops = set()
    for n in ast.walk(tree):
        if isinstance(n, ast.Attribute):
            ops.add("." + n.attr)
        elif isinstance(n, ast.Call) and isinstance(n.func, ast.Name):
            ops.add(n.func.id)
        elif isinstance(n, (ast.For, ast.While)):
            ops.add("<boucle>")
        elif isinstance(n, ast.If):
            ops.add("<si>")
        elif isinstance(n, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)):
            ops.add("<comprehension>")
        elif isinstance(n, ast.Subscript):
            ops.add("<index>")
    return tuple(sorted(ops)) or ("<vide>",)


def buckets(counts: list[int]) -> dict[str, int]:
    b = {"1": 0, "2-5": 0, "6-20": 0, ">20": 0}
    for c in counts:
        b["1" if c == 1 else "2-5" if c <= 5 else "6-20" if c <= 20 else ">20"] += 1
    return b


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--harvest", required=True)
    ap.add_argument("--train-split", required=True)
    ap.add_argument("--topup-ids", required=True)
    ap.add_argument("--verified32", required=True)
    ap.add_argument("--verified100", required=True)
    ap.add_argument("--topup-scored", help="notation des seuls tirages 33-100 (exacte, optionnelle)")
    args = ap.parse_args()

    harvest = {r["task_id"]: r for r in load(args.harvest)}
    train = [r["task_id"] for r in load(args.train_split)]
    topup = {r["task_id"] for r in load(args.topup_ids)}
    v32 = {r["task_id"]: r for r in load(args.verified32)}
    v100 = {r["task_id"]: r for r in load(args.verified100)}

    fails = [t for t in train if harvest[t]["n_ok"] < harvest[t]["n_tests"]]
    ok32 = {t for t in train if v32[t]["verified"]}
    rec32 = [t for t in fails if t in ok32]
    queue32 = [t for t in fails if t not in ok32]

    print(f"TRAIN {len(train)} | échecs greedy {len(fails)} | récupérés 1-32 {len(rec32)}"
          f" | queue à 32 {len(queue32)} (attendu 304/86/218)")
    assert set(queue32) == topup, "queue dérivée ≠ topup218.jsonl — STOP, populations incohérentes"

    # -- cohérences dures sur la notation n=100 --------------------------------
    ncand = {t: v100[t]["n_cand"] for t in train}
    bad = [t for t in train if ncand[t] != (100 if t in topup else 32)]
    print(f"Σ n_cand = {sum(ncand.values())} (attendu 29032) | n_cand incohérents : {bad or 'aucun'}")
    flips = [t for t in rec32 if not v100[t]["verified"]]
    if flips:
        print(f"⚠ NON-DÉTERMINISME : {len(flips)} des 86 perdent leur statut vérifié au re-scoring : {flips}")

    # -- tableau principal -----------------------------------------------------
    new_rec = [t for t in queue32 if v100[t]["verified"]]
    total_rec = len(rec32) - len(flips) + len(new_rec)
    zero_hit = [t for t in queue32 if not v100[t]["verified"]]
    cov = 100 * total_rec / len(fails)
    print("\n=== TABLEAU (prédiction pré-enregistrée : 107-114 récupérés, 35-37 %, queue 190-197) ===")
    print(f"Échecs greedy                 : {len(fails)}")
    print(f"Récupérés tirages 1-32        : {len(rec32)}  (sur 32 tirages)")
    print(f"Nouveaux récupérés 33-100     : {len(new_rec)}  (gain prédit : 21-28)")
    print(f"Récupérés à n=100             : {total_rec}")
    print(f"Couverture finale             : {cov:.1f} %")
    print(f"ZERO-HIT-100 (queue finale)   : {len(zero_hit)}")
    print(f"Réconciliation : {total_rec} récupérés + {len(zero_hit)} ZERO-HIT"
          f" + {len(flips)} flips = {total_rec + len(zero_hit) + len(flips)} (attendu 304)")

    # -- distributions, dénominateurs séparés ----------------------------------
    c86 = [len(v100[t]["verified"]) for t in rec32 if v100[t]["verified"]]
    cnew = [len(v100[t]["verified"]) for t in new_rec]
    print(f"\nDistribution des 86 (sur 32 tirages)      : {buckets(c86)}")
    print(f"Distribution des nouveaux (sur 100 tirages): {buckets(cnew)}")
    if c86:
        print(f"p̂ des 86       (den 32) : médiane {statistics.median(c86) / 32:.3f}"
              f", moyenne {statistics.mean(c86) / 32:.3f}")
    if cnew:
        print(f"p̂ des nouveaux (den 100): médiane {statistics.median(cnew) / 100:.3f}"
              f", moyenne {statistics.mean(cnew) / 100:.3f}")

    # -- pertes dues au seul différentiel --------------------------------------
    lost = [t for t in zero_hit if v100[t]["n_assert_ok"] > 0]
    print(f"\nZERO-HIT-100 mais ≥1 candidat passe les assertions (perdus par le différentiel seul)"
          f" : {len(lost)}/{len(zero_hit)}")
    a218 = sum(v100[t]["n_assert_ok"] for t in queue32)
    f218 = sum(len(v100[t]["verified"]) for t in queue32)
    if a218:
        print(f"Rejet différentiel, candidats des 218 sur LEURS 100 tirages"
              f" : {a218 - f218}/{a218} ({100 * (a218 - f218) / a218:.1f} %)")

    if args.topup_scored:
        ts = {r["task_id"]: r for r in load(args.topup_scored) if r["n_cand"] > 0}
        hors = set(ts) - topup
        if hors:
            print(f"⚠ topup-scored contient {len(hors)} problèmes HORS queue : {sorted(hors)}")
        at = sum(r["n_assert_ok"] for r in ts.values())
        ft = sum(len(r["verified"]) for r in ts.values())
        rec_t = {t for t, r in ts.items() if r["verified"]}
        print(f"EXACT tirages 33-100 seuls : {at} passent les assertions, "
              f"{at - ft} rejetés par le différentiel ({100 * (at - ft) / max(at, 1):.1f} %), "
              f"{len(rec_t)} problèmes récupérés")
        ghosts = set(new_rec) - rec_t
        if ghosts:
            print(f"⚠ FLIP FAVORABLE : {sorted(ghosts)} comptés « nouveaux 33-100 » alors "
                  f"qu'aucun tirage 33-100 ne réussit — succès venu d'un re-scoring des tirages 1-32")

    # -- couverture par famille (familles ayant ≥1 échec greedy) ---------------
    fam: dict[tuple, list[int]] = {}
    for t in fails:
        fam.setdefault(signature(harvest[t]["ref"]), []).append(t)
    rec_set = set(rec32) - set(flips) | set(new_rec)
    covered = {s: sum(1 for t in ts_ if t in rec_set) for s, ts_ in fam.items()}
    full_zero = [s for s, ts_ in fam.items() if covered[s] == 0]
    print(f"\nFamilles avec ≥1 échec : {len(fam)} | entièrement ZERO-HIT : {len(full_zero)}")
    big = sorted(fam.items(), key=lambda kv: -len(kv[1]))[:10]
    for s, ts_ in big:
        print(f"  famille {len(ts_):3d} échecs, {covered[s]:3d} récupérés : {'/'.join(list(s)[:5])}…")


if __name__ == "__main__":
    main()
