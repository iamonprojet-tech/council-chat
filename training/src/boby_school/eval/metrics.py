from __future__ import annotations

from collections.abc import Sequence

from boby_school.eval.types import EvalResult, EvalStatus, RunMetrics


def pass_at_1(results: Sequence[EvalResult]) -> float:
    """Ratio de tâches résolues au premier essai."""
    first_attempts = [r for r in results if r.attempt_number == 1]
    if not first_attempts:
        return 0.0
    return sum(1 for r in first_attempts if r.status == EvalStatus.PASS) / len(first_attempts)


def recovery_at_k(results: Sequence[EvalResult], k: int) -> float:
    """Ratio de tâches résolues en au plus k essais."""
    by_task: dict[str, list[EvalResult]] = {}
    for r in results:
        by_task.setdefault(r.task_id, []).append(r)

    if not by_task:
        return 0.0

    solved = 0
    for attempts in by_task.values():
        considered = [a for a in attempts if a.attempt_number <= k]
        if any(a.status == EvalStatus.PASS for a in considered):
            solved += 1
    return solved / len(by_task)


def latency_percentiles(results: Sequence[EvalResult]) -> tuple[float, float, float, float]:
    """(avg, p50, p95, p99) en ms."""
    if not results:
        return (0.0, 0.0, 0.0, 0.0)
    sorted_lat = sorted(r.latency_ms for r in results)
    n = len(sorted_lat)
    avg = sum(sorted_lat) / n

    def percentile(p: float) -> float:
        idx = max(0, min(n - 1, int(round(p * (n - 1)))))
        return sorted_lat[idx]

    return (avg, percentile(0.50), percentile(0.95), percentile(0.99))


def expected_calibration_error(
    confidences: Sequence[float], correct: Sequence[bool], n_bins: int = 10
) -> float:
    """ECE binning standard. confidences ∈ [0,1], correct ∈ {True,False}."""
    if len(confidences) != len(correct) or not confidences:
        return 0.0

    bins_total = [0] * n_bins
    bins_correct = [0] * n_bins
    bins_conf_sum = [0.0] * n_bins

    for c, ok in zip(confidences, correct, strict=True):
        c_clamped = max(0.0, min(1.0, c))
        idx = min(n_bins - 1, int(c_clamped * n_bins))
        bins_total[idx] += 1
        bins_correct[idx] += int(ok)
        bins_conf_sum[idx] += c_clamped

    total = sum(bins_total)
    ece = 0.0
    for i in range(n_bins):
        if bins_total[i] == 0:
            continue
        acc_bin = bins_correct[i] / bins_total[i]
        conf_bin = bins_conf_sum[i] / bins_total[i]
        ece += (bins_total[i] / total) * abs(acc_bin - conf_bin)
    return ece


def brier_score(confidences: Sequence[float], correct: Sequence[bool]) -> float:
    """Brier = moyenne((conf - {0,1})²). Plus bas = mieux."""
    if len(confidences) != len(correct) or not confidences:
        return 0.0
    return sum((c - int(ok)) ** 2 for c, ok in zip(confidences, correct, strict=True)) / len(
        confidences
    )


def compute_run_metrics(results: Sequence[EvalResult]) -> RunMetrics:
    by_task: dict[str, list[EvalResult]] = {}
    for r in results:
        by_task.setdefault(r.task_id, []).append(r)

    avg_lat, p50, p95, p99 = latency_percentiles(results)

    confidences_with_truth = [
        (r.confidence, r.status == EvalStatus.PASS) for r in results if r.confidence is not None
    ]
    ece: float | None = None
    brier: float | None = None
    if confidences_with_truth:
        confs, truths = zip(*confidences_with_truth, strict=True)
        ece = expected_calibration_error(list(confs), list(truths))
        brier = brier_score(list(confs), list(truths))

    return RunMetrics(
        task_count=len(by_task),
        attempts_total=len(results),
        pass_at_1=pass_at_1(results),
        recovery_at_3=recovery_at_k(results, 3),
        avg_latency_ms=avg_lat,
        p50_latency_ms=p50,
        p95_latency_ms=p95,
        p99_latency_ms=p99,
        total_prompt_tokens=sum(r.prompt_tokens for r in results),
        total_completion_tokens=sum(r.completion_tokens for r in results),
        ece=ece,
        brier_score=brier,
    )
