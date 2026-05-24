#!/usr/bin/env python3
"""Select only canonical chosen candidates and weak baselines for judging/training."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from cli_agents import SYNTHESIS_PROFILE
from add_rejected_baselines import WEAK_TEACHER
from common import ROOT, log_event, read_jsonl, write_jsonl


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--responses", default=str(ROOT / "classroom" / "datasets" / "raw" / "responses_with_synthesis.jsonl"))
    parser.add_argument("--out", default=str(ROOT / "classroom" / "datasets" / "raw" / "training_candidates.jsonl"))
    parser.add_argument("--limit", type=int, default=500)
    args = parser.parse_args()

    rows = read_jsonl(Path(args.responses))
    allowed = {SYNTHESIS_PROFILE.name, WEAK_TEACHER}
    selected = []
    seen_problems: set[str] = set()
    counts: dict[str, int] = {}
    for row in rows:
        teacher = row.get("teacher")
        problem_id = row.get("problem_id")
        if teacher not in allowed or not problem_id:
            continue
        counts.setdefault(problem_id, 0)
        counts[problem_id] += 1
    complete = [pid for pid, count in counts.items() if count >= 2][: args.limit]
    complete_set = set(complete)
    for row in rows:
        if row.get("problem_id") in complete_set and row.get("teacher") in allowed:
            selected.append(row)
            seen_problems.add(row["problem_id"])
    write_jsonl(Path(args.out), selected)
    log_event("phase3_select_candidates", "complete", problems=len(seen_problems), rows=len(selected), out=args.out)
    print(json.dumps({"problems": len(seen_problems), "rows": len(selected)}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
