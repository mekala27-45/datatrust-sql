import json
import unittest
from pathlib import Path

from datatrust_sql import check, exit_code

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "examples" / "net-revenue"


class RevenueTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.report = check(DATA / "contract.json")
        cls.by_id = {c["id"]: c["results"] for c in cls.report["cases"]}

    def test_discriminating_cases(self):
        self.assertEqual(exit_code(self.report), 1)
        for key, case, expected in [
            ("naive", "split", "175.00"),
            ("distinct", "equal", "40.00"),
            ("late", "cutoff", "45.00"),
        ]:
            with self.subTest(key=key):
                self.assertEqual(self.by_id[case][key]["actual"], expected)
                self.assertEqual(self.by_id[case][key]["status"], "fail")
                self.assertEqual(self.by_id["ordinary"][key]["status"], "pass")

    def test_reference_passes_all_cases(self):
        report = check(DATA / "contract.json", DATA / "correct.sql")
        self.assertEqual(exit_code(report), 0)
        self.assertEqual(len(report["cases"]), 9)
        self.assertEqual(self.by_id["mixed"]["correct"]["actual"], "197.20")

    def test_invalid_rows_do_not_receive_scores(self):
        report = check(DATA / "invalid.json")
        self.assertEqual(exit_code(report), 2)
        self.assertEqual(len(report["cases"]), 4)
        for case in report["cases"]:
            self.assertTrue(case["reason"])
            self.assertEqual(case["status"], "invalid")
            self.assertFalse(case["results"])

    def test_published_replay_matches_database(self):
        page = json.loads((ROOT / "docs/report.json").read_text(encoding="utf-8"))
        self.assertEqual({c["id"]: c["results"] for c in page["cases"]}, self.by_id)
