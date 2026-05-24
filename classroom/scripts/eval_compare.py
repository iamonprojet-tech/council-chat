#!/usr/bin/env python3
"""Build an eval report skeleton from judge rankings.

The actual generation/ranking calls are intentionally separated from this
summarizer so costed API runs can be resumed safely. Input JSONL rows should
contain: case_id, setup, rating, beats_claude (bool), judge.
"""

from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path

from common import ROOT, read_jsonl


SETUPS = ["qwen-base", "qwen-sft", "qwen-sft-dpo", "claude-opus-4.7"]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--rankings", default=str(ROOT / "classroom" / "datasets" / "raw" / "eval_rankings.jsonl"))
    parser.add_argument("--out", default=str(ROOT / "classroom" / "reports" / "eval_v1.md"))
    args = parser.parse_args()

    rows = read_jsonl(Path(args.rankings))
    grouped = defaultdict(list)
    for row in rows:
        grouped[row.get("setup")].append(row)

    lines = [
        "# Eval v1 boby-code",
        "",
        "| setup | samples | avg rating | >=9/10 rate | win rate vs Claude |",
        "| --- | ---: | ---: | ---: | ---: |",
    ]
    summary = {}
    for setup in SETUPS:
        items = grouped.get(setup, [])
        if not items:
            lines.append(f"| {setup} | 0 | n/a | n/a | n/a |")
            continue
        ratings = [float(i["rating"]) for i in items if "rating" in i]
        wins = [bool(i.get("beats_claude")) for i in items if setup != "claude-opus-4.7"]
        avg = sum(ratings) / len(ratings) if ratings else 0
        high = sum(1 for r in ratings if r >= 9) / len(ratings) if ratings else 0
        win_rate = sum(1 for w in wins if w) / len(wins) if wins else 1.0
        summary[setup] = {"samples": len(items), "avg_rating": avg, "high_rate": high, "win_rate": win_rate}
        lines.append(f"| {setup} | {len(items)} | {avg:.2f} | {high:.1%} | {win_rate:.1%} |")

    lines.extend(["", "```json", json.dumps(summary, indent=2), "```", ""])
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out).write_text("\n".join(lines), encoding="utf-8")
    print(args.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

