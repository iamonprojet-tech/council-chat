#!/usr/bin/env python3
"""Fail-fast checks for PR-CLASS-0.

This intentionally blocks expensive phases when the upstream teacher/judge or
filtered dataset prerequisites are missing. It does not print secret values.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from common import ROOT, load_provider_config, log_event, read_jsonl


def count(path: Path) -> int:
    return len(read_jsonl(path))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", default=str(ROOT / "classroom" / "configs" / "providers.example.json"))
    parser.add_argument("--require-filtered", action="store_true")
    parser.add_argument("--min-sft", type=int, default=300)
    parser.add_argument("--min-pairs", type=int, default=200)
    args = parser.parse_args()

    problems = count(ROOT / "classroom" / "datasets" / "raw" / "problems_v1.jsonl")
    holdout = count(ROOT / "classroom" / "datasets" / "raw" / "holdout_v1.jsonl")
    responses = count(ROOT / "classroom" / "datasets" / "raw" / "responses_5teachers.jsonl")
    sft = count(ROOT / "classroom" / "datasets" / "filtered" / "sft_dataset.jsonl")
    pairs = count(ROOT / "classroom" / "datasets" / "filtered" / "preference_pairs.jsonl")

    _teacher_budget, teachers = load_provider_config(Path(args.config), "teachers")
    _judge_budget, judges = load_provider_config(Path(args.config), "judges")
    teacher_ready = [p.name for p in teachers if p.enabled and p.api_key]
    judge_ready = [p.name for p in judges if p.enabled and p.api_key]

    failures: list[str] = []
    if problems < 500:
        failures.append(f"raw problems too small: {problems} < 500")
    if holdout < 100:
        failures.append(f"holdout too small: {holdout} < 100")
    if len(teacher_ready) < 5:
        failures.append(f"teacher providers ready: {len(teacher_ready)} < 5")
    if len(judge_ready) < 3:
        failures.append(f"judge providers ready: {len(judge_ready)} < 3")
    if args.require_filtered:
        if sft < args.min_sft:
            failures.append(f"SFT dataset too small: {sft} < {args.min_sft}")
        if pairs < args.min_pairs:
            failures.append(f"preference pairs too small: {pairs} < {args.min_pairs}")

    result = {
        "ok": not failures,
        "problems": problems,
        "holdout": holdout,
        "responses": responses,
        "sft": sft,
        "preference_pairs": pairs,
        "teacher_providers_ready": teacher_ready,
        "judge_providers_ready": judge_ready,
        "failures": failures,
    }
    log_event("preflight", "complete", **result)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if not failures else 2


if __name__ == "__main__":
    raise SystemExit(main())
