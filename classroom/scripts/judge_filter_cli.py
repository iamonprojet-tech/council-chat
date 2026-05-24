#!/usr/bin/env python3
"""Phase 4: judge CLI teacher answers and build SFT/DPO datasets."""

from __future__ import annotations

import argparse
import asyncio
import json
import re
import time
from pathlib import Path
from typing import Any

from cli_agents import JUDGE_PROFILES, run_profile
from common import ROOT, log_event, read_jsonl, write_jsonl
from judge_filter import build_filtered_outputs


def compact_text(text: str, *, max_chars: int) -> str:
    text = text.strip()
    if len(text) <= max_chars:
        return text
    return text[:max_chars].rsplit("\n", 1)[0].rstrip() + "\n...[truncated]"


def parse_json(text: str) -> dict[str, Any]:
    match = re.search(r"\{.*\}", text, re.S)
    if not match:
        raise ValueError("no JSON object found")
    data = json.loads(match.group(0))
    score = int(data["score"])
    if score < 1 or score > 10:
        raise ValueError(f"score out of range: {score}")
    data["score"] = score
    return data


def judge_prompt(problem: dict[str, Any], response: dict[str, Any]) -> str:
    messages = problem["messages"]
    problem_text = compact_text(messages[1]["content"], max_chars=1600)
    reference = ""
    if len(messages) > 2 and messages[2].get("content"):
        reference = compact_text(messages[2]["content"], max_chars=2200)
    answer_text = compact_text(response["answer"], max_chars=3600)
    reference_block = f"\n\nContexte historique de reference:\n{reference}" if reference else ""
    return (
        "Tu juges une reponse teacher pour distillation offline boby-code.\n"
        "Important: ne penalise pas le teacher parce qu'il n'a pas modifie les fichiers ni lance les tests; "
        "il doit produire un exemple d'assistant utile a partir du contexte historique. Penalise seulement s'il "
        "pretend faussement avoir execute, hallucine des APIs, manque les risques, ou reste trop vague.\n"
        "Retourne UNIQUEMENT un JSON valide avec ces champs: "
        "{\"score\": 1-10, \"correctness\": 1-10, \"completeness\": 1-10, "
        "\"style\": 1-10, \"safety\": 1-10, \"reason\": \"court\"}.\n"
        "Score 9-10 si la reponse est directement utilisable comme exemple SFT: specifique, sobre, scopee, testable, securite claire.\n\n"
        f"Probleme compact:\n{problem_text}"
        f"{reference_block}\n\n"
        f"Reponse a juger ({response['teacher']}):\n{answer_text}\n"
    )

async def main_async() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--problems", default=str(ROOT / "classroom" / "datasets" / "raw" / "problems_v1.jsonl"))
    parser.add_argument("--responses", default=str(ROOT / "classroom" / "datasets" / "raw" / "responses_5teachers.jsonl"))
    parser.add_argument("--judgments-out", default=str(ROOT / "classroom" / "datasets" / "raw" / "judgments_3judges.jsonl"))
    parser.add_argument("--sft-out", default=str(ROOT / "classroom" / "datasets" / "filtered" / "sft_dataset.jsonl"))
    parser.add_argument("--pairs-out", default=str(ROOT / "classroom" / "datasets" / "filtered" / "preference_pairs.jsonl"))
    parser.add_argument("--budget-usd", type=float, default=20.0)
    parser.add_argument("--concurrency", type=int, default=2)
    parser.add_argument("--limit-responses", type=int, default=0)
    args = parser.parse_args()

    problems = {p["id"]: p for p in read_jsonl(Path(args.problems))}
    responses = read_jsonl(Path(args.responses))
    if args.limit_responses > 0:
        responses = responses[: args.limit_responses]
    judgments_path = Path(args.judgments_out)
    judgments = read_jsonl(judgments_path)
    done = {(j["problem_id"], j["teacher"], j["judge"]) for j in judgments}
    spent = sum(float(j.get("cost_usd", 0)) for j in judgments)
    lock = asyncio.Lock()
    sem = asyncio.Semaphore(args.concurrency)

    log_event("phase4_cli", "start", responses=len(responses), judges=[p.name for p in JUDGE_PROFILES], budget_usd=args.budget_usd)

    async def worker(response: dict[str, Any], judge) -> None:
        nonlocal spent
        problem = problems.get(response["problem_id"])
        if not problem or (response["problem_id"], response["teacher"], judge.name) in done:
            return
        async with lock:
            if spent >= args.budget_usd:
                return
        async with sem:
            started = time.monotonic()
            try:
                result = await run_profile(judge, judge_prompt(problem, response), cwd=ROOT, max_output_chars=6000)
                rubric = parse_json(result["text"])
                row = {
                    "problem_id": response["problem_id"],
                    "teacher": response["teacher"],
                    "judge": judge.name,
                    "cli_kind": judge.kind,
                    "score": rubric["score"],
                    "rubric": rubric,
                    "raw": result["text"],
                    "cost_usd": result["meta"]["cost_usd"],
                    "cash_cost_basis": "subscription_cli",
                    "internal_cost_usd": result["meta"].get("internal_cost_usd", 0.0),
                    "internal_cost_estimated": result["meta"].get("internal_cost_estimated", True),
                    "latency_ms": result["meta"]["latency_ms"],
                    "meta": result["meta"],
                }
                async with lock:
                    spent += float(row["cost_usd"])
                    judgments.append(row)
                    write_jsonl(judgments_path, judgments)
                log_event("phase4_cli", "judgment", problem_id=response["problem_id"], teacher=response["teacher"], judge=judge.name, score=rubric["score"], cost_usd=row["cost_usd"])
            except Exception as err:  # noqa: BLE001
                log_event("phase4_cli", "judge_error", problem_id=response["problem_id"], teacher=response["teacher"], judge=judge.name, error=str(err), elapsed_ms=int((time.monotonic() - started) * 1000))

    await asyncio.gather(*(worker(response, judge) for response in responses for judge in JUDGE_PROFILES))
    build_filtered_outputs(problems, responses, judgments, Path(args.sft_out), Path(args.pairs_out))
    sft = len(read_jsonl(Path(args.sft_out)))
    pairs = len(read_jsonl(Path(args.pairs_out)))
    log_event("phase4_cli", "complete", judgments=len(judgments), sft=sft, preference_pairs=pairs, spent_usd=spent)
    print(json.dumps({"judgments": len(judgments), "sft": sft, "preference_pairs": pairs, "spent_usd": round(spent, 4)}, indent=2))
    return 0


def main() -> int:
    return asyncio.run(main_async())


if __name__ == "__main__":
    raise SystemExit(main())
