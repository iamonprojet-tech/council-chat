"""Analyse APPARIÉE de deux évaluations : test de McNemar exact bilatéral.

Raison d'être : avant/après répondent aux MÊMES problèmes. Traiter les deux séries comme
indépendantes (MDE non apparié) impose un mur de plusieurs points qui n'a aucune réalité
statistique ici. Ce fichier existe pour que l'erreur ne se reproduise pas.

Seules les cases discordantes portent de l'information :
  b = #(A faux, B juste)  — les convertis
  c = #(A juste, B faux)  — les perdus
Sous H0, chacun des b+c désaccords bascule à pile ou face. Le p bilatéral est donc
2 × P(X ≤ min(b, c)) pour X ~ Binomiale(b + c, 0.5), plafonné à 1. Loi binomiale EXACTE :
pas d'approximation chi2, pas de correction de continuité (b+c est petit ici, ~5 à 10).

Entrée : deux JSONL appariés par « id », chacun {"id": ..., <champ>: 0|1}.
"""

from __future__ import annotations

import argparse
import json
import math
import pathlib
from decimal import ROUND_HALF_UP, Decimal

# Table de référence du projet (n = 164), recalculée par --selftest.
REFERENCE = [
    # b, c, gain affiché, p bilatéral affiché
    (5, 0, "+3.05", "0.063"),
    (6, 0, "+3.66", "0.031"),
    (8, 0, "+4.88", "0.0078"),
    (8, 1, "+4.27", "0.039"),
    (8, 2, "+3.66", "0.109"),
]


def lire(chemin: pathlib.Path, champ: str) -> dict[str, int]:
    """JSONL -> {id: 0|1}. L'id est « id », ou « task_id » (forme écrite par eval_he.py)."""
    res: dict[str, int] = {}
    for n, ligne in enumerate(chemin.read_text().splitlines(), 1):
        if not ligne.strip():
            continue
        rec = json.loads(ligne)
        if "id" not in rec and "task_id" not in rec:
            raise SystemExit(f"{chemin}:{n} : ni « id » ni « task_id » dans {sorted(rec)}")
        if champ not in rec:
            raise SystemExit(f"{chemin}:{n} : champ « {champ} » absent, présents : {sorted(rec)}")
        ident = str(rec.get("id", rec.get("task_id")))
        if ident in res:
            raise SystemExit(f"{chemin}:{n} : id dupliqué « {ident} »")
        # `int()` seul est trop laxiste : int(0.9) vaut 0 et int(3) vaut 3. Le premier ment
        # SILENCIEUSEMENT (un pass@1 de 0,9 compté faux), le second casse l'égalité
        # « delta = (b - c)/n » sans qu'aucun compteur ne s'en aperçoive.
        if rec[champ] not in (0, 1):
            raise SystemExit(
                f"{chemin}:{n} : « {champ} » = {rec[champ]!r}, attendu 0 ou 1 (verdict binaire)")
        res[ident] = int(rec[champ])
    return res


def mcnemar_exact(b: int, c: int) -> float:
    """p bilatéral exact : 2 × P(X ≤ min(b, c)), X ~ Binom(b + c, 0.5), plafonné à 1."""
    n = b + c
    if n == 0:
        return 1.0
    queue = sum(math.comb(n, k) for k in range(min(b, c) + 1)) / 2 ** n
    return min(1.0, 2 * queue)


def analyse(a: dict[str, int], b: dict[str, int]) -> dict:
    if set(a) != set(b):
        seuls_a, seuls_b = sorted(set(a) - set(b)), sorted(set(b) - set(a))
        raise SystemExit(
            f"ids non appariés : {len(seuls_a)} uniquement dans A {seuls_a[:5]}, "
            f"{len(seuls_b)} uniquement dans B {seuls_b[:5]}")

    convertis = [i for i in a if a[i] == 0 and b[i] == 1]
    perdus = [i for i in a if a[i] == 1 and b[i] == 0]
    n = len(a)
    return {
        "n": n,
        "correct_a": sum(a.values()),
        "correct_b": sum(b.values()),
        "acc_a": 100 * sum(a.values()) / n,
        "acc_b": 100 * sum(b.values()) / n,
        "delta_pts": 100 * (len(convertis) - len(perdus)) / n,
        "b_convertis": len(convertis),
        "c_perdus": len(perdus),
        "les_deux_justes": sum(1 for i in a if a[i] == 1 and b[i] == 1),
        "les_deux_faux": sum(1 for i in a if a[i] == 0 and b[i] == 0),
        "p_value": mcnemar_exact(len(convertis), len(perdus)),
        "ids_convertis": convertis,
        "ids_perdus": perdus,
    }


def afficher(r: dict, la: str, lb: str, champ: str) -> None:
    print(f"n = {r['n']} problèmes appariés (champ « {champ} »)")
    print(f"  {la:<8} {r['correct_a']:>4}/{r['n']} = {r['acc_a']:6.2f} %")
    print(f"  {lb:<8} {r['correct_b']:>4}/{r['n']} = {r['acc_b']:6.2f} %")
    print(f"  delta    {r['delta_pts']:+.2f} pts   ({lb} − {la})")
    print()
    print("Table appariée")
    print(f"  b = {r['b_convertis']:>4}  convertis  ({la} faux  -> {lb} juste)")
    print(f"  c = {r['c_perdus']:>4}  perdus     ({la} juste -> {lb} faux)")
    print(f"      {r['les_deux_justes']:>4}  justes des deux côtés")
    print(f"      {r['les_deux_faux']:>4}  faux des deux côtés")
    print()
    print(f"McNemar exact bilatéral (Binomiale n={r['b_convertis'] + r['c_perdus']}, p=0.5) : "
          f"p = {r['p_value']:.6g}")
    print(f"  -> {'SIGNIFICATIF' if r['p_value'] < 0.05 else 'NON significatif'} au seuil 0,05")
    print()
    print(f"convertis ({r['b_convertis']}) : {', '.join(r['ids_convertis']) or '—'}")
    print(f"perdus    ({r['c_perdus']}) : {', '.join(r['ids_perdus']) or '—'}")


def selftest() -> None:
    """Rejoue la table de référence du projet (n = 164) et compare attendu vs obtenu."""
    print("selftest — table de référence, n = 164")
    print(f"{'b':>2} {'c':>2} | {'gain att.':>9} {'gain obt.':>9} | {'p att.':>8} {'p obt.':>8} "
          f"| {'p exact':>10} | verdict")
    ok = True
    for b, c, gain_att, p_att in REFERENCE:
        # 164 ids : les b premiers passent faux -> juste, les c suivants juste -> faux.
        a = {f"HumanEval/{i}": (0 if i < b else 1) for i in range(164)}
        bb = dict(a)
        for i in range(b):
            bb[f"HumanEval/{i}"] = 1
        for i in range(b, b + c):
            bb[f"HumanEval/{i}"] = 0
        r = analyse(a, bb)
        gain_obt = f"{r['delta_pts']:+.2f}"
        p_obt = str(Decimal(r["p_value"]).quantize(Decimal(p_att), rounding=ROUND_HALF_UP))
        bon = (r["b_convertis"], r["c_perdus"], gain_obt, p_obt) == (b, c, gain_att, p_att)
        ok = ok and bon
        print(f"{b:>2} {c:>2} | {gain_att:>9} {gain_obt:>9} | {p_att:>8} {p_obt:>8} "
              f"| {r['p_value']:>10.7f} | {'OK' if bon else 'ÉCHEC'}")
    print("selftest : " + ("5/5 OK" if ok else "ÉCHEC — voir lignes ci-dessus"))
    if not ok:
        raise SystemExit(1)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--a")
    ap.add_argument("--b")
    ap.add_argument("--field", default="correct")
    ap.add_argument("--label-a", default="A")
    ap.add_argument("--label-b", default="B")
    ap.add_argument("--json")
    ap.add_argument("--selftest", action="store_true",
                    help="rejoue la table de référence (n=164) et sort")
    args = ap.parse_args()

    if args.selftest:
        selftest()
        return
    if not args.a or not args.b:
        raise SystemExit("--a et --b sont requis (ou utiliser --selftest)")

    a = lire(pathlib.Path(args.a), args.field)
    b = lire(pathlib.Path(args.b), args.field)
    r = analyse(a, b)
    afficher(r, args.label_a, args.label_b, args.field)

    if args.json:
        out = pathlib.Path(args.json)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps({"label_a": args.label_a, "label_b": args.label_b,
                                   "field": args.field, **r}, indent=2) + "\n")
        print(f"\n[json] {out}")


if __name__ == "__main__":
    main()
