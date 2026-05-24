#!/usr/bin/env python3
"""Add deterministic weak rejected candidates for DPO pairing."""

from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path

from cli_agents import SYNTHESIS_PROFILE, TEACHER_PROFILES
from common import ROOT, log_event, read_jsonl, write_jsonl

WEAK_TEACHER = "weak_baseline"


def weak_answer(problem: dict) -> str:
    user = problem["messages"][1]["content"].splitlines()[0][:180]
    return (
        "Je vais regarder le repo et faire les changements demandes.\n\n"
        f"Sujet: {user}\n\n"
        "Plan vague: lire les fichiers, modifier le code, puis lancer les tests. "
        "Je ne precise pas les fichiers exacts, les contrats, les risques de securite, ni les commandes. "
        "Cette reponse est volontairement incomplete pour servir de rejet DPO: elle manque de details, "
        "ne couvre pas les cas d'erreur, ne decrit pas de patch verifiable et n'est pas suffisante pour boby-code."
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--problems", default=str(ROOT / "classroom" / "datasets" / "raw" / "problems_v1.jsonl"))
    parser.add_argument("--responses", default=str(ROOT / "classroom" / "datasets" / "raw" / "responses_with_synthesis.jsonl"))
    parser.add_argument("--limit", type=int, default=500)
    args = parser.parse_args()

    problems = {p["id"]: p for p in read_jsonl(Path(args.problems))}
    rows = read_jsonl(Path(args.responses))
    existing = {(r["problem_id"], r["teacher"]) for r in rows}
    by_problem: dict[str, set[str]] = defaultdict(set)
    for row in rows:
        by_problem[row["problem_id"]].add(row["teacher"])
    required = {p.name for p in TEACHER_PROFILES} | {SYNTHESIS_PROFILE.name}
    added = 0
    for problem_id, teachers in list(by_problem.items())[: args.limit]:
        if problem_id not in problems or not required.issubset(teachers):
            continue
        key = (problem_id, WEAK_TEACHER)
        if key in existing:
            continue
        rows.append({
            "problem_id": problem_id,
            "teacher": WEAK_TEACHER,
            "cli_kind": "deterministic",
            "answer": weak_answer(problems[problem_id]),
            "cost_usd": 0.0,
            "cash_cost_basis": "deterministic_local",
            "internal_cost_usd": 0.0,
            "internal_cost_estimated": False,
            "latency_ms": 0,
            "meta": {"purpose": "dpo_rejected_baseline"},
        })
        existing.add(key)
        added += 1
    write_jsonl(Path(args.responses), rows)
    log_event("phase3_rejected_baseline", "complete", responses=args.responses, added=added, rows=len(rows))
    print(json.dumps({"added": added, "rows": len(rows)}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
