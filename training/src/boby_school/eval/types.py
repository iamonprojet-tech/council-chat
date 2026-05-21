from __future__ import annotations

from enum import StrEnum
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field


class EvalStatus(StrEnum):
    PASS = "pass"
    FAIL = "fail"
    TIMEOUT = "timeout"
    ERROR = "error"


Language = Literal["typescript", "javascript", "python", "rust", "go"]


class SchoolTask(BaseModel):
    """Une tâche d'évaluation tirée du repo boby ou d'un benchmark public.

    Ground truth = succès aux `tests` exécutés dans la sandbox.
    """

    id: str
    slug: str
    title: str
    description: str
    language: Language
    prompt: str
    tests: list[str] = Field(default_factory=list)
    setup_files: dict[str, str] = Field(default_factory=dict)
    timeout_seconds: int = 30
    tags: list[str] = Field(default_factory=list)
    source: Literal["boby", "humaneval+", "livecodebench", "mbpp", "custom"] = "boby"

    @classmethod
    def from_json_file(cls, path: Path) -> SchoolTask:
        return cls.model_validate_json(path.read_text(encoding="utf-8"))


class EvalResult(BaseModel):
    """Résultat d'une tentative de résolution d'une tâche par un client LLM."""

    task_id: str
    attempt_number: int = 1
    status: EvalStatus
    output_code: str
    stderr: str = ""
    latency_ms: float
    prompt_tokens: int = 0
    completion_tokens: int = 0
    confidence: float | None = None


class RunMetrics(BaseModel):
    """Métriques agrégées sur l'ensemble d'un run d'évaluation."""

    task_count: int
    attempts_total: int
    pass_at_1: float
    recovery_at_3: float
    avg_latency_ms: float
    p50_latency_ms: float
    p95_latency_ms: float
    p99_latency_ms: float
    total_prompt_tokens: int
    total_completion_tokens: int
    ece: float | None = None
    brier_score: float | None = None
