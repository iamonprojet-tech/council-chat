from __future__ import annotations

from boby_school.eval.metrics import (
    brier_score,
    compute_run_metrics,
    expected_calibration_error,
    latency_percentiles,
    pass_at_1,
    recovery_at_k,
)
from boby_school.eval.types import EvalResult, EvalStatus


def make_result(
    task_id: str,
    attempt: int,
    status: EvalStatus,
    latency_ms: float = 100.0,
    confidence: float | None = None,
) -> EvalResult:
    return EvalResult(
        task_id=task_id,
        attempt_number=attempt,
        status=status,
        output_code="// code",
        latency_ms=latency_ms,
        confidence=confidence,
    )


def test_pass_at_1_only_counts_first_attempts() -> None:
    results = [
        make_result("t1", 1, EvalStatus.PASS),
        make_result("t1", 2, EvalStatus.FAIL),
        make_result("t2", 1, EvalStatus.FAIL),
        make_result("t3", 1, EvalStatus.PASS),
    ]
    assert pass_at_1(results) == 2 / 3


def test_pass_at_1_empty_returns_zero() -> None:
    assert pass_at_1([]) == 0.0


def test_recovery_at_3_counts_task_solved_in_k_or_fewer() -> None:
    results = [
        make_result("t1", 1, EvalStatus.FAIL),
        make_result("t1", 2, EvalStatus.FAIL),
        make_result("t1", 3, EvalStatus.PASS),
        make_result("t2", 1, EvalStatus.PASS),
        make_result("t3", 1, EvalStatus.FAIL),
        make_result("t3", 2, EvalStatus.FAIL),
        make_result("t3", 3, EvalStatus.FAIL),
    ]
    assert recovery_at_k(results, 3) == 2 / 3


def test_recovery_at_1_equals_pass_at_1_when_one_attempt_each() -> None:
    results = [
        make_result("t1", 1, EvalStatus.PASS),
        make_result("t2", 1, EvalStatus.FAIL),
    ]
    assert recovery_at_k(results, 1) == pass_at_1(results)


def test_latency_percentiles_sorted_correctly() -> None:
    results = [make_result(f"t{i}", 1, EvalStatus.PASS, latency_ms=float(i)) for i in range(1, 101)]
    avg, p50, p95, p99 = latency_percentiles(results)
    assert avg == 50.5
    assert 50.0 <= p50 <= 51.0
    assert 95.0 <= p95 <= 96.0
    assert 99.0 <= p99 <= 100.0


def test_ece_zero_when_perfectly_calibrated() -> None:
    confidences = [0.05, 0.95, 0.05, 0.95]
    correct = [False, True, False, True]
    assert expected_calibration_error(confidences, correct, n_bins=10) < 0.1


def test_ece_high_when_systematically_overconfident() -> None:
    confidences = [0.95] * 10
    correct = [False] * 10
    assert expected_calibration_error(confidences, correct, n_bins=10) > 0.5


def test_brier_perfect_predictions() -> None:
    assert brier_score([1.0, 0.0, 1.0], [True, False, True]) == 0.0


def test_brier_worst_case() -> None:
    assert brier_score([1.0, 0.0], [False, True]) == 1.0


def test_compute_run_metrics_aggregates_all_fields() -> None:
    results = [
        make_result("t1", 1, EvalStatus.PASS, latency_ms=50.0, confidence=0.9),
        make_result("t2", 1, EvalStatus.FAIL, latency_ms=80.0, confidence=0.3),
        make_result("t2", 2, EvalStatus.PASS, latency_ms=70.0, confidence=0.8),
    ]
    metrics = compute_run_metrics(results)
    assert metrics.task_count == 2
    assert metrics.attempts_total == 3
    assert metrics.pass_at_1 == 0.5
    assert metrics.recovery_at_3 == 1.0
    assert metrics.ece is not None
    assert metrics.brier_score is not None
