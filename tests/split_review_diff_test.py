import contextlib
import importlib.util
import io
from pathlib import Path
import runpy
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/split-review-diff.py"
SPEC = importlib.util.spec_from_file_location("split_review_diff", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class SplitReviewDiffTests(unittest.TestCase):
    def test_multiple_files_preserve_every_byte_and_close_outputs(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / "source"
            data = b"diff --git a/a b/a\n+NUL\x00\xff\r\n" + b"diff --git a/b b/b\n+end"
            source.write_bytes(data)
            self.assertEqual(MODULE.split_diff(str(source), folder), 2)
            self.assertEqual(b"".join(p.read_bytes() for p in sorted(root.glob("file-*.diff"))), data)

    def test_malformed_input_fails_and_empty_input_returns_zero(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "source"
            source.write_bytes(b"unexpected prefix\n")
            with self.assertRaisesRegex(ValueError, "diff_format_invalid"):
                MODULE.split_diff(str(source), folder)
            self.assertEqual(list(Path(folder).glob("file-*.diff")), [])
            source.write_bytes(b"")
            self.assertEqual(MODULE.split_diff(str(source), folder), 0)

    def test_cli_count_matches_reconstructable_output(self):
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "source"
            source.write_bytes(b"diff --git a/a b/a\n+x\n")
            output = io.StringIO()
            with patch.object(sys, "argv", [str(SCRIPT), str(source), folder]), contextlib.redirect_stdout(output):
                runpy.run_path(str(SCRIPT), run_name="__main__")
            self.assertEqual(output.getvalue(), "1\n")
            self.assertEqual((Path(folder) / "file-000001.diff").read_bytes(), source.read_bytes())
