"""Tests hiérarchiques du pilote (PILOTE_C_PREREG.md §Comparaisons + conditions dures).

Les graines ne sont JAMAIS des observations indépendantes : moyenne par problème sur les
trois graines solidaires, puis test apparié unilatéral au niveau problème (permutation de
signes) et IC bootstrap sur les problèmes entiers. Succès = protocole officiel, assertions
MBPP (n_assert_ok du scoring greedy, n=1). Rétention : par graine appariée — parmi les
problèmes réussis par le comparateur à la graine s, part échouée par le bras à la même
graine ; moyenne des trois taux.
"""

from __future__ import annotations

import argparse
import json
import random


def load_arm(paths: list[str]) -> dict[int, list[float]]:
    """task_id -> [succès par graine] (0/1, protocole officiel)."""
    out: dict[int, list[float]] = {}
    for p in paths:
        for r in map(json.loads, open(p)):
            out.setdefault(r["task_id"], []).append(1.0 if r["n_assert_ok"] > 0 else 0.0)
    return out


def compare(a: dict, b: dict, label: str, n_boot: int = 10000, seed: int = 0) -> None:
    """Bras A contre comparateur B, H1 : A > B."""
    ids = sorted(set(a) & set(b))
    d = [sum(a[t]) / len(a[t]) - sum(b[t]) / len(b[t]) for t in ids]
    eff = 100 * sum(d) / len(d)
    rng = random.Random(seed)
    # permutation de signes (test apparié unilatéral)
    obs = sum(d)
    ge = sum(1 for _ in range(n_boot)
             if sum(x if rng.random() < 0.5 else -x for x in d) >= obs)
    p = (ge + 1) / (n_boot + 1)
    # IC bootstrap 95 % sur les problèmes entiers
    boots = sorted(100 * sum(rng.choice(d) for _ in d) / len(d) for _ in range(n_boot))
    lo, hi = boots[int(0.025 * n_boot)], boots[int(0.975 * n_boot)]
    # rétention par graine appariée
    ns = min(len(next(iter(a.values()))), len(next(iter(b.values()))))
    rates = []
    for s in range(ns):
        ok_b = [t for t in ids if b[t][min(s, len(b[t]) - 1)] > 0]
        reg = sum(1 for t in ok_b if a[t][min(s, len(a[t]) - 1)] == 0)
        rates.append(100 * reg / max(len(ok_b), 1))
    conv = sum(1 for t in ids if sum(a[t]) / len(a[t]) > sum(b[t]) / len(b[t]))
    regr = sum(1 for t in ids if sum(a[t]) / len(a[t]) < sum(b[t]) / len(b[t]))
    print(f"\n=== {label} (n={len(ids)} problèmes) ===")
    print(f"effet moyen : {eff:+.2f} pts | IC95 bootstrap [{lo:+.2f}, {hi:+.2f}] "
          f"| p (permutation, unilatéral) = {p:.4f}")
    print(f"conversions {conv} / régressions {regr} | rétention par graine : "
          f"{[f'{r:.1f}%' for r in rates]} (moyenne {sum(rates) / len(rates):.2f} %, seuil < 3 %)")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", nargs="+", required=True)
    ap.add_argument("--replay", nargs="+", required=True)
    ap.add_argument("--rs", nargs="+", required=True)
    ap.add_argument("--hybrid", nargs="+")
    args = ap.parse_args()

    base, rep, rs = load_arm(args.base), load_arm(args.replay), load_arm(args.rs)
    for name, arm in [("BASE", base), ("REPLAY-ONLY", rep), ("RS-SFT", rs)]:
        sc = [100 * sum(v) / len(v) for v in arm.values()]
        per_seed = []
        ns = len(next(iter(arm.values())))
        for s in range(ns):
            per_seed.append(100 * sum(v[s] for v in arm.values()) / len(arm))
        print(f"{name:12s} greedy DEV : {sum(sc) / len(sc):.2f} % "
              f"| par graine {[f'{x:.2f}' for x in per_seed]}")

    compare(rs, rep, "TEST 1 — RS-SFT vs REPLAY-ONLY (gate : ≥ +2,0 pts, p < 0,05)")
    compare(rs, base, "RS-SFT vs BASE (condition : supérieur à BASE)")
    compare(rep, base, "REPLAY-ONLY vs BASE (diagnostic)")
    if args.hybrid:
        hy = load_arm(args.hybrid)
        compare(hy, load_arm(args.rs), "TEST 2 — HYBRID vs RS-SFT (gate : ≥ +1,0 pt, p < 0,05)")


if __name__ == "__main__":
    main()
