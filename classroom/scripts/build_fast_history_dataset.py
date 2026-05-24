#!/usr/bin/env python3
"""Build a fast trusted-history SFT/DPO dataset from extracted git-history rows."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

from common import ROOT, log_event, read_jsonl, write_jsonl


def weak_rejected(problem: dict[str, Any]) -> str:
    user = problem["messages"][1]["content"].strip().splitlines()[0][:220]
    return (
        "Je vais regarder le repo et faire les changements demandes.\n\n"
        f"Sujet: {user}\n\n"
        "Plan vague: lire les fichiers, modifier le code, puis lancer les tests. "
        "Je ne precise pas les fichiers, les contrats, les risques P1/P2, les commandes de verification, "
        "ni les garde-fous de securite. Cette reponse est volontairement incomplete."
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--problems", default=str(ROOT / "classroom" / "datasets" / "raw" / "problems_v1.jsonl"))
    parser.add_argument("--sft-out", default=str(ROOT / "classroom" / "datasets" / "filtered" / "sft_dataset.jsonl"))
    parser.add_argument("--pairs-out", default=str(ROOT / "classroom" / "datasets" / "filtered" / "preference_pairs.jsonl"))
    parser.add_argument("--limit", type=int, default=900)
    parser.add_argument("--min-assistant-chars", type=int, default=200)
    args = parser.parse_args()

    problems = [p for p in read_jsonl(Path(args.problems)) if p.get("split") == "train"]
    sft_rows: list[dict[str, Any]] = []
    pair_rows: list[dict[str, Any]] = []

    for problem in problems:
        if len(sft_rows) >= args.limit:
            break
        messages = problem.get("messages") or []
        if len(messages) < 3 or messages[2].get("role") != "assistant":
            continue
        answer = str(messages[2].get("content") or "").strip()
        if len(answer) < args.min_assistant_chars:
            continue
        system = messages[0]
        user = messages[1]
        sft_rows.append(
            {
                "id": f"history_sft_{problem['id']}",
                "problem_id": problem["id"],
                "teacher": "trusted_git_history",
                "source": problem.get("source"),
                "fast_path": True,
                "messages": [system, user, {"role": "assistant", "content": answer}],
            }
        )
        pair_rows.append(
            {
                "id": f"history_dpo_{problem['id']}",
                "problem_id": problem["id"],
                "prompt": [system, user],
                "chosen": answer,
                "rejected": weak_rejected(problem),
                "chosen_teacher": "trusted_git_history",
                "rejected_teacher": "weak_baseline",
                "fast_path": True,
            }
        )

    write_jsonl(Path(args.sft_out), sft_rows)
    write_jsonl(Path(args.pairs_out), pair_rows)
    log_event(
        "phase4_fast_history",
        "complete",
        sft=len(sft_rows),
        preference_pairs=len(pair_rows),
        source=str(args.problems),
        cash_cost_usd=0.0,
    )
    print(json.dumps({"sft": len(sft_rows), "preference_pairs": len(pair_rows), "cash_cost_usd": 0.0}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
