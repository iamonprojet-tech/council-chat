from __future__ import annotations

import pytest

from boby_school.eval.clients import MockLLMClient
from boby_school.eval.runner import run_suite, run_task
from boby_school.eval.sandbox import StubSandbox
from boby_school.eval.types import EvalStatus, SchoolTask


def make_task(task_id: str, expected_substrings: list[str]) -> SchoolTask:
    return SchoolTask(
        id=task_id,
        slug=task_id,
        title=f"Test task {task_id}",
        description="...",
        language="typescript",
        prompt="Write a function...",
        tests=expected_substrings,
    )


async def test_run_task_passes_when_mock_outputs_match() -> None:
    task = make_task("t1", ["return"])
    client = MockLLMClient(scripted_responder=lambda _p: ("return 42;", 0.7))
    sandbox = StubSandbox()
    results = await run_task(task, client, sandbox, max_attempts=3)
    assert len(results) == 1
    assert results[0].status == EvalStatus.PASS
    assert results[0].attempt_number == 1


async def test_run_task_retries_until_pass() -> None:
    task = make_task("t2", ["correct"])
    call_count = {"n": 0}

    def responder(_prompt: str) -> tuple[str, float]:
        call_count["n"] += 1
        return ("correct answer", 0.8) if call_count["n"] >= 2 else ("wrong", 0.4)

    client = MockLLMClient(scripted_responder=responder)
    sandbox = StubSandbox()
    results = await run_task(task, client, sandbox, max_attempts=3)
    assert len(results) == 2
    assert results[0].status == EvalStatus.FAIL
    assert results[1].status == EvalStatus.PASS


async def test_run_task_gives_up_after_max_attempts() -> None:
    task = make_task("t3", ["never matches"])
    client = MockLLMClient(scripted_responder=lambda _p: ("nope", 0.1))
    sandbox = StubSandbox()
    results = await run_task(task, client, sandbox, max_attempts=3)
    assert len(results) == 3
    assert all(r.status == EvalStatus.FAIL for r in results)


async def test_run_suite_aggregates_metrics_correctly() -> None:
    tasks = [
        make_task("t1", ["alpha"]),
        make_task("t2", ["beta"]),
    ]

    def responder(prompt: str) -> tuple[str, float]:
        if "alpha" in prompt.lower() or "previous" not in prompt:
            return ("alpha implementation", 0.9) if "t1" in prompt or "alpha" in prompt else (
                "beta implementation",
                0.85,
            )
        return ("beta implementation", 0.85)

    client = MockLLMClient(
        scripted_responder=lambda p: ("alpha and beta implementation", 0.9)
    )
    sandbox = StubSandbox()
    results, metrics = await run_suite(tasks, client, sandbox, max_attempts=3)
    assert metrics.task_count == 2
    assert metrics.pass_at_1 == 1.0
    assert all(r.attempt_number == 1 for r in results)


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
