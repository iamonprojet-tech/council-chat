#!/usr/bin/env python3
"""Collect multi-teacher answers for classroom problems.

Providers are read from classroom/configs/providers.example.json by default.
Only enabled providers with a present API key are called. The script stops
before crossing the configured hard budget using conservative token estimates.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import random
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


def prompt_messages(problem: dict[str, Any]) -> list[dict[str, str]]:
    messages = problem["messages"]
    return [
        {"role": "system", "content": messages[0]["content"]},
        {"role": "user", "content": messages[1]["content"]},
    ]


async def call_with_retries(provider, messages, *, max_tokens: int, retries: int) -> tuple[str, dict[str, Any]]:
    last_err: Exception | None = None
    for attempt in range(retries + 1):
        try:
            return await asyncio.to_thread(
                chat_completion,
                provider,
                messages,
                temperature=0.2,
                max_tokens=max_tokens,
            )
        except Exception as err:  # noqa: BLE001 - logged and retried.
            last_err = err
            await asyncio.sleep((2**attempt) + random.random())
    raise RuntimeError(str(last_err))


async def main_async() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--problems", default=str(ROOT / "classroom" / "datasets" / "raw" / "problems_v1.jsonl"))
    parser.add_argument("--config", default=str(ROOT / "classroom" / "configs" / "providers.example.json"))
    parser.add_argument("--out", default=str(ROOT / "classroom" / "datasets" / "raw" / "responses_5teachers.jsonl"))
    parser.add_argument("--limit", type=int, default=500)
    parser.add_argument("--max-tokens", type=int, default=2048)
    parser.add_argument("--retries", type=int, default=3)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    budget, providers = load_provider_config(Path(args.config), "teachers")
    providers = [p for p in providers if p.enabled and p.api_key]
    problems = [p for p in read_jsonl(Path(args.problems)) if p.get("split") == "train"][: args.limit]
    existing = read_jsonl(Path(args.out))
    done = {(r["problem_id"], r["teacher"]) for r in existing}
    rows = list(existing)
    errors: list[str] = []
    spent = sum(float(r.get("cost_usd", 0)) for r in rows)

    if args.dry_run:
        log_event("phase3", "dry_run", problems=len(problems), providers=[p.name for p in providers], budget=budget)
        print(json.dumps({"dry_run": True, "problems": len(problems), "providers": [p.name for p in providers]}))
        return 0
    if not providers:
        log_event("phase3", "blocked_no_providers", config=args.config)
        raise SystemExit("No enabled teacher provider has its API key in the environment.")

    semaphores = {p.name: asyncio.Semaphore(max(1, int(p.rate_limit_rps))) for p in providers}
    last_call = {p.name: 0.0 for p in providers}
    lock = asyncio.Lock()
    out = Path(args.out)

    async def worker(problem: dict[str, Any], provider) -> None:
        nonlocal spent
        key = (problem["id"], provider.name)
        if key in done:
            return
        messages = prompt_messages(problem)
        input_text = json.dumps(messages, ensure_ascii=False)
        reserve = estimate_cost_usd(input_text, "x" * args.max_tokens * 4, provider.input_per_mtok, provider.output_per_mtok)
        async with lock:
            if spent + reserve > budget:
                log_event("phase3", "budget_stop", spent=spent, reserve=reserve, budget=budget)
                return
        async with semaphores[provider.name]:
            min_gap = 1.0 / max(provider.rate_limit_rps, 0.1)
            wait = min_gap - (time.monotonic() - last_call[provider.name])
            if wait > 0:
                await asyncio.sleep(wait)
            last_call[provider.name] = time.monotonic()
            started = time.monotonic()
            try:
                answer, usage = await call_with_retries(provider, messages, max_tokens=args.max_tokens, retries=args.retries)
                cost = estimate_cost_usd(input_text, answer, provider.input_per_mtok, provider.output_per_mtok)
                row = {
                    "id": stable_id(problem["id"], provider.name, prefix="resp"),
                    "problem_id": problem["id"],
                    "teacher": provider.name,
                    "model": provider.model,
                    "answer": answer,
                    "usage": usage,
                    "cost_usd": round(cost, 6),
                    "latency_ms": int((time.monotonic() - started) * 1000),
                }
                async with lock:
                    spent += cost
                    rows.append(row)
                    write_jsonl(out, rows)
                log_event("phase3", "teacher_answer", problem_id=problem["id"], teacher=provider.name, cost_usd=cost)
            except Exception as err:  # noqa: BLE001 - keep batch alive.
                async with lock:
                    errors.append(f"{provider.name}: {type(err).__name__}")
                log_event("phase3", "teacher_error", problem_id=problem["id"], teacher=provider.name, error=str(err))

    tasks = [worker(problem, provider) for problem in problems for provider in providers]
    await asyncio.gather(*tasks)
    # Le job TypeScript lit toujours ce chemin. Même vide, le fichier fait
    # partie du contrat de phase et évite un ENOENT trompeur.
    write_jsonl(out, rows)
    if not rows:
        provider_names = ", ".join(p.name for p in providers)
        raise RuntimeError(
            f"Aucune réponse professeur obtenue ({provider_names}). "
            f"{len(errors)} appel(s) fournisseur ont échoué; consulter le journal Classroom."
        )
    log_event("phase3", "complete", responses=len(rows), spent_usd=spent)
    print(json.dumps({"responses": len(rows), "spent_usd": round(spent, 4)}, indent=2))
    return 0


def main() -> int:
    return asyncio.run(main_async())


if __name__ == "__main__":
    raise SystemExit(main())
