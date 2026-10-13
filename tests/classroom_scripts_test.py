from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch


ROOT = Path(__file__).resolve().parents[1]
SCRIPT_DIR = ROOT / "classroom" / "scripts"
sys.path.insert(0, str(SCRIPT_DIR))

import collect_teachers  # noqa: E402
import judge_filter  # noqa: E402

RUNNER_SPEC = importlib.util.spec_from_file_location(
    "boby_python_coverage_runner",
    ROOT / "scripts" / "python-coverage-runner.py",
)
assert RUNNER_SPEC is not None and RUNNER_SPEC.loader is not None
python_coverage_runner = importlib.util.module_from_spec(RUNNER_SPEC)
RUNNER_SPEC.loader.exec_module(python_coverage_runner)


def provider(name: str) -> SimpleNamespace:
    return SimpleNamespace(
        name=name,
        enabled=True,
        api_key="offline-test-key",
        model="offline-model",
        rate_limit_rps=1000.0,
        input_per_mtok=0.0,
        output_per_mtok=0.0,
    )


class ClassroomScriptsTest(unittest.IsolatedAsyncioTestCase):
    async def test_collect_writes_stable_response_id(self) -> None:
        problem = {
            "id": "problem-1",
            "split": "train",
            "messages": [
                {"role": "system", "content": "system"},
                {"role": "user", "content": "question"},
            ],
        }
        writes: list[list[dict[str, object]]] = []

        def read_rows(path: Path) -> list[dict[str, object]]:
            return [problem] if "problems" in path.name else []

        with tempfile.TemporaryDirectory() as tmp, patch.object(
            sys,
            "argv",
            [
                "collect_teachers.py",
                "--problems", str(Path(tmp) / "problems.jsonl"),
                "--config", str(Path(tmp) / "providers.json"),
                "--out", str(Path(tmp) / "responses.jsonl"),
                "--limit", "1",
            ],
        ), patch.object(
            collect_teachers,
            "load_provider_config",
            return_value=(10.0, [provider("teacher-a")]),
        ), patch.object(
            collect_teachers,
            "read_jsonl",
            side_effect=read_rows,
        ), patch.object(
            collect_teachers,
            "write_jsonl",
            side_effect=lambda _path, rows: writes.append([dict(row) for row in rows]),
        ), patch.object(
            collect_teachers,
            "estimate_cost_usd",
            return_value=0.01,
        ), patch.object(
            collect_teachers,
            "call_with_retries",
            new=AsyncMock(return_value=("answer", {"tokens": 1})),
        ), patch.object(collect_teachers, "log_event"):
            self.assertEqual(await collect_teachers.main_async(), 0)

        self.assertTrue(writes)
        row = writes[-1][0]
        self.assertEqual(row["problem_id"], "problem-1")
        self.assertRegex(str(row["id"]), r"^resp_")

    async def test_collect_fails_honestly_when_all_providers_fail(self) -> None:
        problem = {
            "id": "problem-2",
            "split": "train",
            "messages": [
                {"role": "system", "content": "system"},
                {"role": "user", "content": "question"},
            ],
        }
        writes: list[list[dict[str, object]]] = []

        def read_rows(path: Path) -> list[dict[str, object]]:
            return [problem] if "problems" in path.name else []

        with tempfile.TemporaryDirectory() as tmp, patch.object(
            sys,
            "argv",
            [
                "collect_teachers.py",
                "--problems", str(Path(tmp) / "problems.jsonl"),
                "--config", str(Path(tmp) / "providers.json"),
                "--out", str(Path(tmp) / "responses.jsonl"),
                "--limit", "1",
            ],
        ), patch.object(
            collect_teachers,
            "load_provider_config",
            return_value=(10.0, [provider("teacher-fail")]),
        ), patch.object(
            collect_teachers,
            "read_jsonl",
            side_effect=read_rows,
        ), patch.object(
            collect_teachers,
            "write_jsonl",
            side_effect=lambda _path, rows: writes.append([dict(row) for row in rows]),
        ), patch.object(
            collect_teachers,
            "estimate_cost_usd",
            return_value=0.01,
        ), patch.object(
            collect_teachers,
            "call_with_retries",
            new=AsyncMock(side_effect=RuntimeError("offline failure")),
        ), patch.object(collect_teachers, "log_event"):
            with self.assertRaisesRegex(RuntimeError, "Aucune réponse professeur obtenue"):
                await collect_teachers.main_async()

        self.assertEqual(writes[-1], [])

    async def test_judge_preserves_or_backfills_response_id(self) -> None:
        current = {"id": "resp_existing", "problem_id": "p", "teacher": "t"}
        legacy = {"problem_id": "p", "teacher": "t"}
        self.assertEqual(judge_filter.response_identifier(current), "resp_existing")
        self.assertRegex(judge_filter.response_identifier(legacy), r"^resp_")

        problem = {
            "id": "problem-judge",
            "messages": [
                {"role": "system", "content": "system"},
                {"role": "user", "content": "question"},
            ],
        }
        response = {
            "id": "resp_source",
            "problem_id": "problem-judge",
            "teacher": "teacher-a",
            "answer": "answer",
        }
        written: list[tuple[str, list[dict[str, object]]]] = []

        def read_rows(path: Path) -> list[dict[str, object]]:
            if "problems" in path.name:
                return [problem]
            if "responses" in path.name:
                return [response]
            return []

        with tempfile.TemporaryDirectory() as tmp, patch.object(
            sys,
            "argv",
            [
                "judge_filter.py",
                "--problems", str(Path(tmp) / "problems.jsonl"),
                "--responses", str(Path(tmp) / "responses.jsonl"),
                "--config", str(Path(tmp) / "providers.json"),
                "--sft-out", str(Path(tmp) / "sft.jsonl"),
                "--pairs-out", str(Path(tmp) / "pairs.jsonl"),
                "--judgments-out", str(Path(tmp) / "judgments.jsonl"),
            ],
        ), patch.object(
            judge_filter,
            "load_provider_config",
            return_value=(10.0, [provider("judge-a")]),
        ), patch.object(
            judge_filter,
            "read_jsonl",
            side_effect=read_rows,
        ), patch.object(
            judge_filter,
            "write_jsonl",
            side_effect=lambda path, rows: written.append((Path(path).name, [dict(row) for row in rows])),
        ), patch.object(
            judge_filter,
            "estimate_cost_usd",
            return_value=0.01,
        ), patch.object(
            judge_filter,
            "call_judge",
            new=AsyncMock(return_value=({"score": 9}, '{"score": 9}')),
        ), patch.object(judge_filter, "log_event"):
            self.assertEqual(await judge_filter.main_async(), 0)

        judgments = next(rows for name, rows in written if name == "judgments.jsonl")
        self.assertEqual(judgments[0]["response_id"], "resp_source")


class PythonCoverageRunnerTest(unittest.TestCase):
    def test_arguments_grouping_and_report_are_deterministic(self) -> None:
        args = python_coverage_runner.parse_args([
            "--out", "/tmp/report.json",
            "--start-dir", "offline-tests",
            "--pattern", "check_*.py",
        ])
        self.assertEqual((args.out, args.start_dir, args.pattern), (
            "/tmp/report.json", "offline-tests", "check_*.py",
        ))

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "scripts" / "tool.py"
            source.parent.mkdir(parents=True)
            source.write_text("VALUE = 1\n", encoding="utf-8")
            test_source = root / "tests" / "tool_test.py"
            test_source.parent.mkdir(parents=True)
            test_source.write_text("assert True\n", encoding="utf-8")
            text_source = root / "scripts" / "note.txt"
            text_source.write_text("note\n", encoding="utf-8")
            outside = Path(tempfile.gettempdir()) / "outside-boby-coverage.py"

            grouped = python_coverage_runner.group_repository_hits({
                (str(source), 1): 3,
                (str(test_source), 1): 1,
                (str(text_source), 1): 1,
                (str(outside), 1): 1,
            }, root)
            self.assertEqual(grouped, {source.resolve(): {1: 3}})
            report = python_coverage_runner.build_report(grouped, root)
            self.assertEqual(report["version"], 1)
            self.assertEqual(report["files"]["scripts/tool.py"]["hits"], {"1": 3})
            destination = root / "artifacts" / "coverage.json"
            python_coverage_runner.write_report(destination, report)
            self.assertEqual(json.loads(destination.read_text(encoding="utf-8")), report)

    def test_main_accepts_injected_offline_tracer_and_propagates_test_status(self) -> None:
        source = ROOT / "classroom" / "scripts" / "collect_teachers.py"

        class FakeTracer:
            def __init__(self, **kwargs: object) -> None:
                self.kwargs = kwargs

            def runfunc(self, function: object, *args: object) -> object:
                return function(*args)

            def results(self) -> SimpleNamespace:
                return SimpleNamespace(counts={(str(source), 1): 1})

        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "python.json"
            success = SimpleNamespace(wasSuccessful=lambda: True)
            failure = SimpleNamespace(wasSuccessful=lambda: False)
            self.assertEqual(python_coverage_runner.main(
                ["--out", str(output)],
                tracer_factory=FakeTracer,
                test_callable=lambda _start, _pattern: success,
            ), 0)
            self.assertIn("classroom/scripts/collect_teachers.py", json.loads(output.read_text())["files"])
            self.assertEqual(python_coverage_runner.main(
                ["--out", str(output)],
                tracer_factory=FakeTracer,
                test_callable=lambda _start, _pattern: failure,
            ), 1)


if __name__ == "__main__":
    unittest.main()
