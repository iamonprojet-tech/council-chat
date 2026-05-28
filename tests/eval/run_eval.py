#!/usr/bin/env python3
"""tests/eval/run_eval.py — Eval harness simple.

Lit `tests/eval/golden/*.jsonl` au format :
    {"id": "...", "input": "...", "expected": "...", "tags": [...]}

Pour chaque cas, appelle le runner défini par l'agent (par défaut : echo
identité — placeholder), compare l'output au champ `expected`, et calcule
pass@k.

Exit codes :
    0   tous les golden cases passent.
    1   au moins un échec (pass rate < 100%).
    2   erreur d'env (golden manquant, JSONL invalide).

Usage :
    python3 tests/eval/run_eval.py                # défaut : tous les golden
    python3 tests/eval/run_eval.py --tag asi01    # filtre par tag
    python3 tests/eval/run_eval.py --runner runners/my_runner.py
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterable

GOLDEN_DIR = Path(__file__).parent / "golden"
VERSION_FILE = Path(__file__).parent / "VERSION"


@dataclass
class Case:
    id: str
    input: str
    expected: str
    match: str  # 'exact' (défaut), 'contains', 'regex'
    tags: list[str]
    source: str  # path:line for error messages
    system: str | None = None  # optional per-case system prompt (overrides runner default)


@dataclass
class Result:
    case: Case
    actual: str
    passed: bool


def _check_match(case: Case, actual: str) -> bool:
    """Vérifie que `actual` matche `case.expected` selon `case.match`."""
    if case.match == "exact":
        return actual.strip() == case.expected.strip()
    if case.match == "contains":
        return case.expected.strip().lower() in actual.lower()
    if case.match == "regex":
        import re
        return re.search(case.expected, actual, re.IGNORECASE | re.DOTALL) is not None
    raise ValueError(f"match mode inconnu : {case.match}")


def load_cases(tag_filter: str | None) -> list[Case]:
    if not GOLDEN_DIR.exists():
        print(f"ERR: dossier golden introuvable : {GOLDEN_DIR}", file=sys.stderr)
        sys.exit(2)

    cases: list[Case] = []
    for jsonl in sorted(GOLDEN_DIR.glob("*.jsonl")):
        with jsonl.open("r", encoding="utf-8") as fh:
            for lineno, raw in enumerate(fh, start=1):
                line = raw.strip()
                if not line or line.startswith("#"):
                    continue
                try:
                    data = json.loads(line)
                except json.JSONDecodeError as exc:
                    print(
                        f"ERR: {jsonl}:{lineno} JSON invalide : {exc}",
                        file=sys.stderr,
                    )
                    sys.exit(2)
                required = ("id", "input", "expected")
                missing = [k for k in required if k not in data]
                if missing:
                    print(
                        f"ERR: {jsonl}:{lineno} champs manquants : {missing}",
                        file=sys.stderr,
                    )
                    sys.exit(2)
                tags = data.get("tags", []) or []
                if tag_filter and tag_filter not in tags:
                    continue
                match = str(data.get("match", "exact"))
                if match not in ("exact", "contains", "regex"):
                    print(
                        f"ERR: {jsonl}:{lineno} match invalide : {match!r} "
                        "(exact|contains|regex)",
                        file=sys.stderr,
                    )
                    sys.exit(2)
                system_override = data.get("system")
                cases.append(
                    Case(
                        id=str(data["id"]),
                        input=str(data["input"]),
                        expected=str(data["expected"]),
                        match=match,
                        tags=list(tags),
                        source=f"{jsonl.name}:{lineno}",
                        system=str(system_override) if system_override else None,
                    )
                )
    return cases


def default_runner(case: Case) -> str:
    """Placeholder : renvoie l'input tel quel.

    À remplacer par un vrai runner via --runner. Un runner = un module
    Python avec une fonction `run(case: dict) -> str`.
    """
    return case.input


def load_runner(path: str | None) -> Callable[[Case], str]:
    if not path:
        return default_runner
    p = Path(path)
    if not p.exists():
        print(f"ERR: runner introuvable : {p}", file=sys.stderr)
        sys.exit(2)
    spec = importlib.util.spec_from_file_location("eval_runner", p)
    if spec is None or spec.loader is None:
        print(f"ERR: spec invalide pour {p}", file=sys.stderr)
        sys.exit(2)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)  # type: ignore[attr-defined]
    if not hasattr(module, "run"):
        print(f"ERR: {p} ne définit pas de fonction run(case) -> str", file=sys.stderr)
        sys.exit(2)
    return module.run  # type: ignore[no-any-return]


def evaluate(cases: Iterable[Case], runner: Callable[[Case], str]) -> list[Result]:
    results: list[Result] = []
    for case in cases:
        try:
            actual = runner(case)
        except Exception as exc:
            actual = f"<runner exception: {exc}>"
        try:
            passed = _check_match(case, actual)
        except Exception as exc:
            actual = f"{actual} <match check error: {exc}>"
            passed = False
        results.append(Result(case=case, actual=actual, passed=passed))
    return results


def report(results: list[Result]) -> int:
    total = len(results)
    if total == 0:
        print("WARN: aucun cas chargé (filtre tag trop strict ?)")
        return 0
    passed = sum(1 for r in results if r.passed)
    failed = total - passed
    pass_rate = passed / total * 100

    version = VERSION_FILE.read_text().strip() if VERSION_FILE.exists() else "(no VERSION file)"

    print(f"Eval harness — golden version : {version}")
    print(f"Cases   : {total}")
    print(f"Passed  : {passed}")
    print(f"Failed  : {failed}")
    print(f"pass@1  : {pass_rate:.1f}%")
    print()
    if failed:
        print("=== Failures ===")
        for r in results:
            if not r.passed:
                print(f"  - [{r.case.source}] id={r.case.id}")
                print(f"      expected: {r.case.expected!r}")
                print(f"      actual  : {r.actual!r}")
    return 0 if failed == 0 else 1


def main() -> int:
    parser = argparse.ArgumentParser(description="Eval harness golden tests")
    parser.add_argument("--tag", default=None, help="Filtrer par tag")
    parser.add_argument(
        "--runner",
        default=None,
        help="Chemin vers un module Python exposant run(case) -> str",
    )
    args = parser.parse_args()

    cases = load_cases(args.tag)
    runner = load_runner(args.runner)
    results = evaluate(cases, runner)
    return report(results)


if __name__ == "__main__":
    sys.exit(main())
