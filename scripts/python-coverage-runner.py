#!/usr/bin/env python3
"""Run offline Python unit tests and emit a deterministic line-hit report."""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import trace
import unittest
from pathlib import Path
from typing import Callable, Mapping


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True)
    parser.add_argument("--start-dir", default="tests")
    parser.add_argument("--pattern", default="*_test.py")
    return parser.parse_args(argv)


def discover_and_run(start_dir: str, pattern: str) -> unittest.result.TestResult:
    suite = unittest.defaultTestLoader.discover(start_dir, pattern=pattern)
    return unittest.TextTestRunner(stream=sys.stderr, verbosity=2).run(suite)


def group_repository_hits(
    counts: Mapping[tuple[str, int], int],
    root: Path,
) -> dict[Path, dict[int, int]]:
    grouped: dict[Path, dict[int, int]] = {}
    for (filename, line), count in counts.items():
        path = Path(filename).resolve()
        try:
            rel = path.relative_to(root)
        except ValueError:
            continue
        if rel.parts[0] == "tests" or path.suffix != ".py":
            continue
        grouped.setdefault(path, {})[int(line)] = int(count)
    return grouped


def build_report(grouped: Mapping[Path, Mapping[int, int]], root: Path) -> dict[str, object]:
    files: dict[str, object] = {}
    for path, hits in sorted(grouped.items(), key=lambda item: str(item[0])):
        source = path.read_bytes()
        rel = path.relative_to(root).as_posix()
        files[rel] = {
            "source_sha256": hashlib.sha256(source).hexdigest(),
            "hits": {str(line): count for line, count in sorted(hits.items())},
        }
    return {"version": 1, "files": files}


def write_report(destination: Path, report: Mapping[str, object]) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


def main(
    argv: list[str] | None = None,
    *,
    tracer_factory: Callable[..., trace.Trace] = trace.Trace,
    test_callable: Callable[[str, str], unittest.result.TestResult] = discover_and_run,
) -> int:
    args = parse_args(argv)

    root = Path.cwd().resolve()
    tracer = tracer_factory(count=True, trace=False, ignoredirs=[sys.prefix, sys.base_prefix])
    result = tracer.runfunc(test_callable, args.start_dir, args.pattern)
    grouped = group_repository_hits(tracer.results().counts, root)
    write_report(Path(args.out), build_report(grouped, root))
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(main())
