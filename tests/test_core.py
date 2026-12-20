"""Synthetic cases for paired verdicts, evidence and the installed CLI."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from memora_core import check, integrity
from memora_core.receipt import paired_receipt


def rows(*values):
    return [dict(question="item" + str(i), expected="a", actual=v)
            for i, v in enumerate(values, 1)]


class EngineTests(unittest.TestCase):
    def test_fix_does_not_cancel_regression(self):
        report = check(rows("a", "b", "b"), rows("c", "a", "a"), min_accuracy=60)
        self.assertFalse(report.passed)
        self.assertGreater(report.delta, 0)
        self.assertEqual((report.wins, report.losses), (2, 1))

    def test_abstain(self):
        item = [dict(question="unknown", expected=None, actual=None)]
        self.assertEqual(check(item, item).rejected, 1)
        self.assertFalse(check(item, [dict(item[0], actual="v2")]).passed)

    def test_incomplete_comparisons(self):
        for invalid in ([], rows("a"), rows("a", "b")[::-1], rows(True, "b")):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                check(rows("a", "b"), invalid)

    def test_critical_miss(self):
        old = rows("a", "b")
        receipt = paired_receipt(old, old, critical=[1], min_accuracy=50)
        self.assertTrue(receipt["accuracyPassed"])
        self.assertEqual(receipt["status"], "FAIL")
        self.assertEqual(receipt["cases"][1]["change"], "existing")
        for invalid in ([-1], [1, 1], [2], [True]):
            with self.assertRaises(ValueError):
                paired_receipt(old, old, critical=invalid)

    def test_trace_is_digest_only(self):
        after = rows("b")
        after[0]["evidence"] = {"sha256": "a" * 64}
        receipt = paired_receipt(rows("a"), after)
        self.assertNotIn("item1", json.dumps(receipt))
        self.assertEqual(receipt["cases"][0]["evidence"], after[0]["evidence"])
        for value in (None, {}, {"sha256": "bad"}, {"sha256": "a" * 64, "raw": "text"}):
            after[0]["evidence"] = value
            with self.assertRaises(ValueError):
                paired_receipt(rows("a"), after)

    def test_integrity(self):
        case = dict(id="c", required=["v2"], forbidden=["v1"], before=["v2"])
        for after, outcome in ((["v2"], "PASS"), (None, "HOLD"), ([], "BLOCK"),
                               (["v1", "v2"], "BLOCK"), (["more", "v2"], "BLOCK")):
            result = integrity(dict(version=1, k=2, cases=[dict(case, after=after)]))
            self.assertEqual(result["decision"], outcome)

    def test_cli(self):
        with tempfile.TemporaryDirectory() as folder:
            first, second = (Path(folder) / name for name in ("before", "after"))
            first.write_text(json.dumps(rows("a")))
            for table, expected in ((rows("a"), 0), (rows("b"), 1), ([], 2)):
                second.write_text(json.dumps(table))
                result = subprocess.run(
                    [sys.executable, "-m", "memora_core", first, second, "--json"],
                    capture_output=True, text=True, check=False,
                )
                self.assertEqual(result.returncode, expected, result.stderr)
                self.assertNotIn("item1", result.stdout + result.stderr)
