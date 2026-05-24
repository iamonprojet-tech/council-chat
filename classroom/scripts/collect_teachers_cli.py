#!/usr/bin/env python3
"""Phase 3: collect five teacher answers using boby CLI agents."""

from __future__ import annotations

import argparse
import asyncio
import json
import time
from pathlib import Path
from typing import Any

from cli_agents import TEACHER_PROFILES, run_profile
from common import ROOT, log_event, read_jsonl, write_jsonl


def compact_text(text: str, *, max_chars: int = 2800, max_files: int = 18) -> str:
    lines = text.splitlines()
    out: list[str] = []
    in_files = False
    file_count = 0
    for line in lines:
        if line.strip() == "Fichiers touches:":
            in_files = True
            out.append(line)
            continue
        if in_files and line.strip():
            if file_count < max_files:
                out.append(line)
            elif file_count == max_files:
                out.append("... [files truncated]")
            file_count += 1
            continue
        out.append(line)
    compact = "\n".join(out).strip()
    if len(compact) > max_chars:
        compact = compact[:max_chars].rsplit("\n", 1)[0].rstrip() + "\n...[truncated]"
    return compact


def teacher_prompt(problem: dict[str, Any]) -> str:
    messages = problem["messages"]
    problem_text = compact_text(messages[1]["content"], max_chars=1600)
    reference = ""
    if len(messages) > 2 and messages[2].get("content"):
        reference = compact_text(messages[2]["content"], max_chars=2000, max_files=10)
    reference_block = f"\n\nContexte historique verifie a synthetiser:\n{reference}" if reference else ""
    return (
        f"Systeme cible:\n{messages[0]['content']}\n\n"
        f"Probleme boby-code compact:\n{problem_text}"
        f"{reference_block}\n\n"
        "Produis une reponse assistant ideale pour entrainer boby-code. "
        "Ne lis pas le repo, ne lance pas de commandes, ne pretends pas avoir execute des tests. "
        "Synthetise le contexte historique en solution actionnable. Maximum 450 mots. "
        "Inclure: plan court, structure de patch ou code cible, tests a lancer, risques P1/P2. "
        "Style direct, sans emoji, sans marketing."
    )

async def main_async() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--problems", default=str(ROOT / "classroom" / "datasets" / "raw" / "problems_v1.jsonl"))
    parser.add_argument("--out", default=str(ROOT / "classroom" / "datasets" / "raw" / "responses_5teachers.jsonl"))
    parser.add_argument("--limit", type=int, default=500)
    parser.add_argument("--budget-usd", type=float, default=30.0)
    parser.add_argument("--concurrency", type=int, default=2)
    parser.add_argument("--profiles", default=",".join(p.name for p in TEACHER_PROFILES))
    args = parser.parse_args()

    wanted = {p.strip() for p in args.profiles.split(",") if p.strip()}
    profiles = [p for p in TEACHER_PROFILES if p.name in wanted]
    if len(profiles) < 5:
        raise SystemExit(f"need 5 teacher profiles, got {len(profiles)}: {[p.name for p in profiles]}")

    problems = [p for p in read_jsonl(Path(args.problems)) if p.get("split") == "train"][: args.limit]
    out = Path(args.out)
    rows = read_jsonl(out)
    done = {(r["problem_id"], r["teacher"]) for r in rows}
    spent = sum(float(r.get("cost_usd", 0)) for r in rows)
    lock = asyncio.Lock()
    sem = asyncio.Semaphore(args.concurrency)

    log_event("phase3_cli", "start", problems=len(problems), profiles=[p.name for p in profiles], budget_usd=args.budget_usd)

    async def worker(problem: dict[str, Any], profile) -> None:
        nonlocal spent
        if (problem["id"], profile.name) in done:
            return
        async with lock:
            if spent >= args.budget_usd:
                return
        async with sem:
            started = time.monotonic()
            try:
                result = await run_profile(profile, teacher_prompt(problem), cwd=ROOT)
                row = {
                    "problem_id": problem["id"],
                    "teacher": profile.name,
                    "cli_kind": profile.kind,
                    "answer": result["text"],
                    "cost_usd": result["meta"]["cost_usd"],
                    "cash_cost_basis": "subscription_cli",
                    "internal_cost_usd": result["meta"].get("internal_cost_usd", 0.0),
                    "internal_cost_estimated": result["meta"].get("internal_cost_estimated", True),
                    "latency_ms": result["meta"]["latency_ms"],
                    "meta": result["meta"],
                }
                async with lock:
                    spent += float(row["cost_usd"])
                    rows.append(row)
                    write_jsonl(out, rows)
                log_event("phase3_cli", "teacher_answer", problem_id=problem["id"], teacher=profile.name, cost_usd=row["cost_usd"], latency_ms=row["latency_ms"])
            except Exception as err:  # noqa: BLE001
                log_event("phase3_cli", "teacher_error", problem_id=problem["id"], teacher=profile.name, error=str(err), elapsed_ms=int((time.monotonic() - started) * 1000))

    tasks = [worker(problem, profile) for problem in problems for profile in profiles]
    await asyncio.gather(*tasks)
    log_event("phase3_cli", "complete", responses=len(rows), spent_usd=spent)
    print(json.dumps({"responses": len(rows), "spent_usd": round(spent, 4)}, indent=2))
    return 0


def main() -> int:
    return asyncio.run(main_async())


if __name__ == "__main__":
    raise SystemExit(main())
