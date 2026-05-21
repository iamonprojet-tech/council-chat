from __future__ import annotations

from abc import ABC, abstractmethod

from pydantic import BaseModel

from boby_school.eval.types import SchoolTask


class SandboxResult(BaseModel):
    passed: bool
    stdout: str = ""
    stderr: str = ""
    exit_code: int | None = None
    timed_out: bool = False


class Sandbox(ABC):
    @abstractmethod
    async def execute(self, task: SchoolTask, candidate_code: str) -> SandboxResult: ...


class StubSandbox(Sandbox):
    """Sandbox stub pour S1 — vérifie uniquement que le code généré contient les substrings
    attendus présents dans `task.tests`. À remplacer en S2 par Docker rootless local, puis
    en S3 par la classroom Firecracker via broker VPS.
    """

    async def execute(self, task: SchoolTask, candidate_code: str) -> SandboxResult:
        if not task.tests:
            return SandboxResult(passed=True, stdout="(no tests defined)", exit_code=0)

        missing = [needle for needle in task.tests if needle not in candidate_code]
        if missing:
            return SandboxResult(
                passed=False,
                stderr=f"missing expected substrings: {missing!r}",
                exit_code=1,
            )
        return SandboxResult(passed=True, stdout="all substring checks passed", exit_code=0)
