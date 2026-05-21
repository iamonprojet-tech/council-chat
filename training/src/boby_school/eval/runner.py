from __future__ import annotations

import argparse
import asyncio
import json
from pathlib import Path

from boby_school.eval.clients import LLMClient, MockLLMClient, VLLMClient
from boby_school.eval.metrics import compute_run_metrics
from boby_school.eval.sandbox import Sandbox, StubSandbox
from boby_school.eval.types import EvalResult, EvalStatus, RunMetrics, SchoolTask


def load_tasks(directory: Path) -> list[SchoolTask]:
    return sorted(
        (SchoolTask.from_json_file(p) for p in directory.glob("*.json")),
        key=lambda t: t.id,
    )


async def run_task(
    task: SchoolTask,
    client: LLMClient,
    sandbox: Sandbox,
    max_attempts: int = 3,
) -> list[EvalResult]:
    results: list[EvalResult] = []
    prompt = task.prompt

    for attempt in range(1, max_attempts + 1):
        completion = await client.complete(prompt)
        sandbox_result = await sandbox.execute(task, completion.text)

        status = EvalStatus.PASS if sandbox_result.passed else EvalStatus.FAIL
        results.append(
            EvalResult(
                task_id=task.id,
                attempt_number=attempt,
                status=status,
                output_code=completion.text,
                stderr=sandbox_result.stderr,
                latency_ms=completion.latency_ms,
                prompt_tokens=completion.prompt_tokens,
                completion_tokens=completion.completion_tokens,
                confidence=completion.confidence,
            )
        )

        if status == EvalStatus.PASS:
            break

        prompt = (
            f"{task.prompt}\n\n# Previous attempt failed:\n{completion.text}\n\n"
            f"# Error: {sandbox_result.stderr}\n\nRetry, fixing the error above:"
        )

    return results


async def run_suite(
    tasks: list[SchoolTask],
    client: LLMClient,
    sandbox: Sandbox,
    max_attempts: int = 3,
) -> tuple[list[EvalResult], RunMetrics]:
    all_results: list[EvalResult] = []
    for task in tasks:
        task_results = await run_task(task, client, sandbox, max_attempts=max_attempts)
        all_results.extend(task_results)
    metrics = compute_run_metrics(all_results)
    return all_results, metrics


def _build_client(name: str, base_url: str | None, model: str) -> LLMClient:
    if name == "mock":
        return MockLLMClient(scripted_responder=lambda p: ("// mock implementation\n", 0.5))
    if name == "vllm":
        if not base_url:
            raise SystemExit("--base-url is required when --client vllm")
        return VLLMClient(base_url=base_url, model=model)
    raise SystemExit(f"unknown client: {name}")


def main() -> None:
    parser = argparse.ArgumentParser(description="boby School Eval Suite runner")
    parser.add_argument("--tasks", type=Path, required=True, help="dossier des tâches JSON")
    parser.add_argument("--client", choices=["mock", "vllm"], default="mock")
    parser.add_argument("--base-url", default=None, help="endpoint vLLM (requis si --client vllm)")
    parser.add_argument("--model", default="qwen3-27b")
    parser.add_argument("--max-attempts", type=int, default=3)
    parser.add_argument("--output", type=Path, default=None)
    args = parser.parse_args()

    tasks = load_tasks(args.tasks)
    if not tasks:
        raise SystemExit(f"no tasks found in {args.tasks}")

    client = _build_client(args.client, args.base_url, args.model)
    sandbox: Sandbox = StubSandbox()

    results, metrics = asyncio.run(
        run_suite(tasks, client, sandbox, max_attempts=args.max_attempts)
    )

    print(f"\n== Run on {metrics.task_count} tasks ({metrics.attempts_total} attempts) ==")
    print(f"pass@1       : {metrics.pass_at_1:.2%}")
    print(f"recovery@3   : {metrics.recovery_at_3:.2%}")
    print(
        f"latency (ms) : avg={metrics.avg_latency_ms:.1f} "
        f"p50={metrics.p50_latency_ms:.1f} "
        f"p95={metrics.p95_latency_ms:.1f} "
        f"p99={metrics.p99_latency_ms:.1f}"
    )
    print(
        f"tokens       : prompt={metrics.total_prompt_tokens} "
        f"completion={metrics.total_completion_tokens}"
    )
    if metrics.ece is not None:
        print(f"ECE          : {metrics.ece:.4f}")
        print(f"Brier        : {metrics.brier_score:.4f}")

    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "metrics": metrics.model_dump(),
            "results": [r.model_dump() for r in results],
        }
        args.output.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        print(f"\nrun saved → {args.output}")


if __name__ == "__main__":
    main()
