#!/usr/bin/env python3
"""Phase 3b: synthesize five teacher answers into one canonical response."""

from __future__ import annotations

import argparse
import asyncio
import json
import time
from collections import defaultdict
from pathlib import Path
from typing import Any

from cli_agents import SYNTHESIS_PROFILE, TEACHER_PROFILES, run_profile
from collect_teachers_cli import compact_text
from common import ROOT, log_event, read_jsonl, write_jsonl


def synthesis_prompt(problem: dict[str, Any], responses: list[dict[str, Any]]) -> str:
    messages = problem["messages"]
    problem_text = compact_text(messages[1]["content"], max_chars=1600)
    reference = ""
    if len(messages) > 2 and messages[2].get("content"):
        reference = compact_text(messages[2]["content"], max_chars=2000, max_files=10)
    teacher_blocks = []
    for row in sorted(responses, key=lambda r: r["teacher"]):
        answer = compact_text(row.get("answer", ""), max_chars=1400, max_files=8)
        teacher_blocks.append(f"## {row['teacher']}\n{answer}")
    return (
        "Objectif: produire une reponse assistant finale pour SFT boby-code a partir de 5 profs.\n"
        "Contraintes: ne pas dire que tu as execute des commandes; ne pas inventer de lignes exactes; "
        "garder les details utiles et les risques P1/P2; style boby direct.\n\n"
        f"Probleme:\n{problem_text}\n\n"
        f"Contexte historique verifie:\n{reference}\n\n"
        f"Reponses des 5 profs:\n\n{chr(10).join(teacher_blocks)}\n\n"
        "Retour attendu: une seule reponse canonique, 450-700 mots, avec sections courtes: "
        "Plan, Patch cible, Tests, Risques. Pas d'emoji."
    )


async def main_async() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--problems", default=str(ROOT / "classroom" / "datasets" / "raw" / "problems_v1.jsonl"))
    parser.add_argument("--responses", default=str(ROOT / "classroom" / "datasets" / "raw" / "responses_5teachers.jsonl"))
    parser.add_argument("--out", default=str(ROOT / "classroom" / "datasets" / "raw" / "responses_with_synthesis.jsonl"))
    parser.add_argument("--limit", type=int, default=500)
    parser.add_argument("--concurrency", type=int, default=2)
    args = parser.parse_args()

    problems = {p["id"]: p for p in read_jsonl(Path(args.problems))}
    source_rows = read_jsonl(Path(args.responses))
    out = Path(args.out)
    rows = read_jsonl(out)
    existing_synth = {r["problem_id"] for r in rows if r.get("teacher") == SYNTHESIS_PROFILE.name}
    source_keys = {(r["problem_id"], r["teacher"]) for r in source_rows}
    existing_keys = {(r["problem_id"], r["teacher"]) for r in rows}
    for row in source_rows:
        key = (row["problem_id"], row["teacher"])
        if key not in existing_keys:
            rows.append(row)
            existing_keys.add(key)

    by_problem: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in source_rows:
        by_problem[row["problem_id"]].append(row)
    required = {p.name for p in TEACHER_PROFILES}
    problem_ids = [
        pid for pid, grouped in by_problem.items()
        if pid in problems and required.issubset({r["teacher"] for r in grouped})
    ][: args.limit]

    lock = asyncio.Lock()
    sem = asyncio.Semaphore(args.concurrency)
    log_event("phase3_synthesis_cli", "start", problems=len(problem_ids), profile=SYNTHESIS_PROFILE.name)

    async def worker(problem_id: str) -> None:
        if problem_id in existing_synth:
            return
        async with sem:
            started = time.monotonic()
            try:
                grouped = by_problem[problem_id]
                result = await run_profile(SYNTHESIS_PROFILE, synthesis_prompt(problems[problem_id], grouped), cwd=ROOT, max_output_chars=12000)
                row = {
                    "problem_id": problem_id,
                    "teacher": SYNTHESIS_PROFILE.name,
                    "cli_kind": SYNTHESIS_PROFILE.kind,
                    "answer": result["text"],
                    "source_teachers": sorted(r["teacher"] for r in grouped),
                    "cost_usd": result["meta"]["cost_usd"],
                    "cash_cost_basis": "subscription_cli",
                    "internal_cost_usd": result["meta"].get("internal_cost_usd", 0.0),
                    "internal_cost_estimated": result["meta"].get("internal_cost_estimated", True),
                    "latency_ms": result["meta"]["latency_ms"],
                    "meta": result["meta"],
                }
                async with lock:
                    rows.append(row)
                    write_jsonl(out, rows)
                log_event("phase3_synthesis_cli", "synthesized", problem_id=problem_id, latency_ms=row["latency_ms"], cost_usd=row["cost_usd"])
            except Exception as err:  # noqa: BLE001
                log_event("phase3_synthesis_cli", "synthesis_error", problem_id=problem_id, error=str(err), elapsed_ms=int((time.monotonic() - started) * 1000))

    await asyncio.gather(*(worker(pid) for pid in problem_ids))
    total_synth = len([r for r in rows if r.get("teacher") == SYNTHESIS_PROFILE.name])
    log_event("phase3_synthesis_cli", "complete", rows=len(rows), synthesized=total_synth)
    print(json.dumps({"rows": len(rows), "synthesized": total_synth, "spent_usd": 0.0}, indent=2))
    return 0


def main() -> int:
    return asyncio.run(main_async())


if __name__ == "__main__":
    raise SystemExit(main())
