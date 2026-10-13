"""Point d'entrée CLI de `scripts/python-coverage-runner.py`.

Sans `raise SystemExit(main())`, une suite Python en échec sortirait en 0 et la
campagne de couverture serait déclarée verte à tort. Ce test exécute le module
comme `__main__` et vérifie que le code de retour de `main()` devient bien le
code de sortie du processus, dans les deux sens.

Le traceur réel est remplacé par une doublure : `trace.Trace.runfunc` appelle
`sys.settrace(None)` en sortie, ce qui désarmerait le traceur de la campagne en
cours. La doublure n'enlève rien au comportement mesuré ici (propagation du
code de retour et écriture du rapport).
"""

import json
import runpy
import sys
import tempfile
import trace
import unittest
from pathlib import Path

RUNNER = Path(__file__).resolve().parents[1] / "scripts" / "python-coverage-runner.py"

FAILING_TEST = """import unittest


class Rouge(unittest.TestCase):
    def test_rouge(self):
        self.fail("echec attendu par le test du point d'entree")
"""


class _StubResults:
    counts: dict = {}


class _StubTracer:
    def __init__(self, **kwargs):
        self.kwargs = kwargs

    def runfunc(self, func, *args, **kwargs):
        return func(*args, **kwargs)

    def results(self):
        return _StubResults()


class PythonCoverageRunnerEntryPointTest(unittest.TestCase):
    def _run_entry_point(self, start_dir: Path, pattern: str, out: Path) -> int:
        loader = unittest.defaultTestLoader
        saved_argv = sys.argv
        saved_path = list(sys.path)
        saved_trace = trace.Trace
        saved_top = loader._top_level_dir
        # La découverte englobante a déjà figé une racine ; le chargeur est un
        # singleton, il refuserait un répertoire hors de cette racine.
        loader._top_level_dir = None
        sys.argv = [
            str(RUNNER),
            "--out", str(out),
            "--start-dir", str(start_dir),
            "--pattern", pattern,
        ]
        trace.Trace = _StubTracer
        try:
            with self.assertRaises(SystemExit) as raised:
                runpy.run_path(str(RUNNER), run_name="__main__")
        finally:
            sys.argv = saved_argv
            sys.path[:] = saved_path
            trace.Trace = saved_trace
            loader._top_level_dir = saved_top
        return raised.exception.code

    def test_suite_verte_sort_en_zero_et_ecrit_le_rapport(self):
        with tempfile.TemporaryDirectory() as tmp:
            empty = Path(tmp) / "sans-test"
            empty.mkdir()
            out = Path(tmp) / "rapport" / "python-coverage.json"
            code = self._run_entry_point(empty, "aucun_*_test.py", out)
            self.assertEqual(code, 0)
            # Le rapport est écrit même sans hit : sa forme est le contrat lu
            # par la gate (`version` + `files`), le répertoire est créé.
            self.assertEqual(
                json.loads(out.read_text(encoding="utf-8")),
                {"version": 1, "files": {}},
            )

    def test_suite_rouge_sort_en_un(self):
        with tempfile.TemporaryDirectory() as tmp:
            suite_dir = Path(tmp) / "avec-echec"
            suite_dir.mkdir()
            (suite_dir / "rouge_test.py").write_text(FAILING_TEST, encoding="utf-8")
            out = Path(tmp) / "python-coverage.json"
            saved_modules = dict(sys.modules)
            try:
                code = self._run_entry_point(suite_dir, "rouge_test.py", out)
            finally:
                for name in set(sys.modules) - set(saved_modules):
                    del sys.modules[name]
            self.assertEqual(code, 1)
            # Le rapport est produit malgré l'échec : la gate doit pouvoir
            # distinguer « suite rouge » de « mesure absente ».
            self.assertEqual(json.loads(out.read_text(encoding="utf-8"))["version"], 1)


if __name__ == "__main__":
    unittest.main()
