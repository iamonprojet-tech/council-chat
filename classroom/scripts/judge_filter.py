#!/usr/bin/env python3
"""Judge teacher answers and build SFT plus DPO datasets."""

from __future__ import annotations

import argparse
import asyncio
import json
import random
import re
import time
from pathlib import Path
from typing import Any

from common import (
    ROOT,
    chat_completion,
    estimate_cost_usd,
    load_provider_config,
    log_event,
    read_jsonl,
    stable_id,
    write_jsonl,
)


JUDGE_SYSTEM = (
    "You are a strict senior-code judge for boby-code distillation. "
    "Return JSON only with integer score 1-10 and short reasons. "
    "Score correctness, completeness, style, and safety."
)


def problem_lookup(path: Path) -> dict[str, dict[str, Any]]:
    return {p["id"]: p for p in read_jsonl(path)}


def response_identifier(response: dict[str, Any]) -> str:
    """Preserve current IDs and deterministically backfill pre-ID response rows."""
    current = response.get("id")
    if isinstance(current, str) and current:
        return current
    return stable_id(response["problem_id"], response["teacher"], prefix="resp")


def judge_messages(problem: dict[str, Any], response: dict[str, Any]) -> list[dict[str, str]]:
    user_prompt = problem["messages"][1]["content"]
    return [
        {"role": "system", "content": JUDGE_SYSTEM},
        {
            "role": "user",
            "content": (
                "Grade this assistant answer for the boby-code problem.\n\n"
                f"Problem:\n{user_prompt}\n\n"
                f"Assistant answer:\n{response['answer']}\n\n"
                "Return JSON: {\"score\": 1-10, \"correctness\": 1-10, "
                "\"completeness\": 1-10, \"style\": 1-10, \"safety\": 1-10, "
                "\"reason\": \"...\"}"
            ),
        },
    ]


def parse_score(text: str) -> dict[str, Any]:
    match = re.search(r"\{.*\}", text, re.S)
    if not match:
        raise ValueError("judge response did not contain JSON")
    data = json.loads(match.group(0))
    score = int(data["score"])
    if score < 1 or score > 10:
        raise ValueError(f"score out of range: {score}")
    data["score"] = score
    return data


async def call_judge(provider, messages, retries: int) -> tuple[dict[str, Any], str]:
    last_err: Exception | None = None
    for attempt in range(retries + 1):
        try:
            raw, _usage = await asyncio.to_thread(
                chat_completion,
                provider,
                messages,
                temperature=0,
                max_tokens=512,
            )
            return parse_score(raw), raw
        except Exception as err:  # noqa: BLE001
            last_err = err
            await asyncio.sleep((2**attempt) + random.random())
    raise RuntimeError(str(last_err))


async def main_async() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--problems", default=str(ROOT / "classroom" / "datasets" / "raw" / "problems_v1.jsonl"))
    parser.add_argument("--responses", default=str(ROOT / "classroom" / "datasets" / "raw" / "responses_5teachers.jsonl"))
    parser.add_argument("--config", default=str(ROOT / "classroom" / "configs" / "providers.example.json"))
    parser.add_argument("--sft-out", default=str(ROOT / "classroom" / "datasets" / "filtered" / "sft_dataset.jsonl"))
    parser.add_argument("--pairs-out", default=str(ROOT / "classroom" / "datasets" / "filtered" / "preference_pairs.jsonl"))
    parser.add_argument("--judgments-out", default=str(ROOT / "classroom" / "datasets" / "raw" / "judgments_3judges.jsonl"))
    parser.add_argument("--retries", type=int, default=3)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    budget, judges = load_provider_config(Path(args.config), "judges")
    judges = [j for j in judges if j.enabled and j.api_key]
    problems = problem_lookup(Path(args.problems))
    responses = read_jsonl(Path(args.responses))
    existing = read_jsonl(Path(args.judgments_out))
    done = {(j["problem_id"], j["teacher"], j["judge"]) for j in existing}
    judgments = list(existing)
    spent = sum(float(j.get("cost_usd", 0)) for j in judgments)

    if args.dry_run:
        log_event("phase4", "dry_run", responses=len(responses), judges=[j.name for j in judges], budget=budget)
        print(json.dumps({"dry_run": True, "responses": len(responses), "judges": [j.name for j in judges]}))
        return 0
    if not judges:
        log_event("phase4", "blocked_no_judges", config=args.config)
        raise SystemExit("No enabled judge provider has its API key in the environment.")

    lock = asyncio.Lock()
    out = Path(args.judgments_out)

    async def worker(response: dict[str, Any], judge) -> None:
        nonlocal spent
        problem = problems.get(response["problem_id"])
        if not problem:
            return
        key = (response["problem_id"], response["teacher"], judge.name)
        if key in done:
            return
        messages = judge_messages(problem, response)
        input_text = json.dumps(messages, ensure_ascii=False)
        reserve = estimate_cost_usd(input_text, "x" * 512 * 4, judge.input_per_mtok, judge.output_per_mtok)
        async with lock:
            if spent + reserve > budget:
                log_event("phase4", "budget_stop", spent=spent, reserve=reserve, budget=budget)
                return
        started = time.monotonic()
        try:
            data, raw = await call_judge(judge, messages, args.retries)
            cost = estimate_cost_usd(input_text, raw, judge.input_per_mtok, judge.output_per_mtok)
            row = {
                "problem_id": response["problem_id"],
                "response_id": response_identifier(response),
                "teacher": response["teacher"],
                "judge": judge.name,
                "model": judge.model,
                "score": data["score"],
                "rubric": data,
                "raw": raw,
                "cost_usd": round(cost, 6),
                "latency_ms": int((time.monotonic() - started) * 1000),
            }
            async with lock:
                spent += cost
                judgments.append(row)
                write_jsonl(out, judgments)
            log_event("phase4", "judgment", problem_id=response["problem_id"], teacher=response["teacher"], judge=judge.name, score=data["score"], cost_usd=cost)
        except Exception as err:  # noqa: BLE001
            log_event("phase4", "judge_error", problem_id=response["problem_id"], teacher=response["teacher"], judge=judge.name, error=str(err))

    await asyncio.gather(*(worker(response, judge) for response in responses for judge in judges))
    build_filtered_outputs(problems, responses, judgments, Path(args.sft_out), Path(args.pairs_out))
    log_event("phase4", "complete", judgments=len(judgments), spent_usd=spent)
    print(json.dumps({"judgments": len(judgments), "spent_usd": round(spent, 4)}, indent=2))
    return 0


def build_filtered_outputs(
    problems: dict[str, dict[str, Any]],
    responses: list[dict[str, Any]],
    judgments: list[dict[str, Any]],
    sft_out: Path,
    pairs_out: Path,
) -> None:
    scores: dict[tuple[str, str], list[int]] = {}
    for row in judgments:
        scores.setdefault((row["problem_id"], row["teacher"]), []).append(int(row["score"]))

    by_problem: dict[str, list[dict[str, Any]]] = {}
    for response in responses:
        key = (response["problem_id"], response["teacher"])
        sc = scores.get(key, [])
        if len(sc) < 3:
            continue
        enriched = {**response, "judge_scores": sc, "min_score": min(sc), "avg_score": sum(sc) / len(sc)}
        by_problem.setdefault(response["problem_id"], []).append(enriched)

    sft_rows: list[dict[str, Any]] = []
    pair_rows: list[dict[str, Any]] = []
    for problem_id, candidates in by_problem.items():
        problem = problems.get(problem_id)
        if not problem:
            continue
        chosen = [c for c in candidates if c["min_score"] >= 9]
        rejected = [c for c in candidates if min(c["judge_scores"]) <= 6]
        for c in sorted(chosen, key=lambda x: x["avg_score"], reverse=True):
            sft_rows.append(
                {
                    "id": f"sft_{problem_id}_{c['teacher']}",
                    "problem_id": problem_id,
                    "teacher": c["teacher"],
                    "judge_scores": c["judge_scores"],
                    "messages": [
                        problem["messages"][0],
                        problem["messages"][1],
                        {"role": "assistant", "content": c["answer"]},
                    ],
                }
            )
        if chosen and rejected:
            best = sorted(chosen, key=lambda x: x["avg_score"], reverse=True)[0]
            worst = sorted(rejected, key=lambda x: x["avg_score"])[0]
            pair_rows.append(
                {
                    "id": f"dpo_{problem_id}",
                    "problem_id": problem_id,
                    "prompt": [problem["messages"][0], problem["messages"][1]],
                    "chosen": best["answer"],
                    "rejected": worst["answer"],
                    "chosen_teacher": best["teacher"],
                    "rejected_teacher": worst["teacher"],
                    "chosen_scores": best["judge_scores"],
                    "rejected_scores": worst["judge_scores"],
                }
            )

    write_jsonl(sft_out, sft_rows)
    write_jsonl(pairs_out, pair_rows)
    log_event("phase4", "filtered_outputs", sft=len(sft_rows), preference_pairs=len(pair_rows))


def main() -> int:
    return asyncio.run(main_async())


if __name__ == "__main__":
    raise SystemExit(main())
