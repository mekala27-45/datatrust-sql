import json
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path

from datatrust_sql import check, exit_code
from datatrust_sql.cli import main


class CheckerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.path = self.root / "metric.json"
        self.sql = self.root / "total.sql"
        self.sql.write_text(
            "SELECT SUM(amount) FROM sales; -- revenue", encoding="utf-8"
        )
        self.rows = {"sales": [[1, "0.10"], [2, "0.20"]], "items": [[1, 1]]}
        self.contract = {
            "name": "total",
            "tables": {
                "sales": {
                    "columns": {"id": "INTEGER", "amount": "DECIMAL(14,2)"},
                    "primary_key": "id",
                },
                "items": {
                    "columns": {"id": "INTEGER", "sale_id": "INTEGER"},
                    "primary_key": "id",
                    "references": {"sale_id": "sales.id"},
                },
            },
            "queries": {"sum": "total.sql"},
            "cases": [{"id": "fraction", "expected": "0.30", "rows": self.rows}],
        }

    def save(self):
        self.path.write_text(json.dumps(self.contract), encoding="utf-8")

    def test_scientific_notation_survives_binding(self):
        self.rows["sales"] = [[1, "1E+2"], [2, "raw-token"]]
        self.contract["cases"][0]["expected"] = "1200.00"
        text = json.dumps(self.contract).replace('"raw-token"', "1.10e+3")
        self.path.write_text(text, encoding="utf-8")
        self.assertEqual(exit_code(check(self.path)), 0)

    def test_malformed_decimals_are_rejected(self):
        self.rows["sales"][0][1] = "3._4"
        self.save()
        case = check(self.path)["cases"][0]
        self.assertEqual(case["status"], "invalid")
        self.assertEqual(case["results"], {})

    def test_exact_sum_and_isolated_cases(self):
        self.contract["cases"].append(
            {
                "id": "negative",
                "expected": "-1",
                "rows": {"sales": [[1, "-1.00"]], "items": []},
            }
        )
        self.save()
        report = check(self.path)
        self.assertEqual(exit_code(report), 0)
        self.assertEqual(
            [c["results"]["sum"]["actual"] for c in report["cases"]], ["0.30", "-1.00"]
        )
        self.assertEqual(report, check(self.path))

    def test_bad_result_reaches_cli(self):
        self.save()
        candidate = self.root / "candidate.sql"
        candidate.write_text("SELECT 0.31", encoding="utf-8")
        output = StringIO()
        with redirect_stdout(output):
            code = main(["check", str(self.path), "--json", "--query", str(candidate)])
        self.assertEqual(code, 1)
        results = json.loads(output.getvalue())["cases"][0]["results"]
        self.assertEqual(set(results), {"candidate"})
        self.assertEqual(results["candidate"]["status"], "fail")

    def test_malformed_data_blocks_all_queries(self):
        for row in [
            [1, "1.00"],
            [3, None],
            [None, "1.00"],
            [3],
            [True, "3.00"],
            [3, "0.001"],
            [3, "NaN"],
            [3, "1000000000000.00"],
        ]:
            with self.subTest(row=row):
                self.rows["sales"].append(row)
                self.save()
                report = check(self.path)
                case = report["cases"][0]
                self.assertEqual((exit_code(report), case["status"]), (2, "invalid"))
                self.assertEqual(case["results"], {})
                self.assertTrue(case["reason"])
                self.rows["sales"].pop()

    def test_orphan_reference_is_not_a_query_failure(self):
        self.rows["items"].append([2, 9])
        self.save()
        case = check(self.path)["cases"][0]
        self.assertIn("no matching sales.id", case["reason"])
        self.assertEqual(case["results"], {})

    def test_invalid_schema_rejected_before_running(self):
        self.contract["tables"]["sales"]["columns"]["amount"] = "INTEGER, extra INTEGER"
        self.save()
        with self.assertRaisesRegex(ValueError, "Unsupported type"):
            check(self.path)

    def test_empty_contract_cannot_pass(self):
        self.contract["cases"] = []
        self.save()
        with self.assertRaisesRegex(ValueError, "at least one case"):
            check(self.path)

    def test_duplicate_case_rejected(self):
        self.contract["cases"] *= 2
        self.save()
        with self.assertRaisesRegex(ValueError, "unique"):
            check(self.path)

    def test_no_unchecked_file_read(self):
        self.contract["queries"] = {"other": "../other.sql"}
        self.save()
        with self.assertRaisesRegex(ValueError, "contract directory"):
            check(self.path)

    def test_query_errors_do_not_overwrite_passing_results(self):
        self.contract["queries"] = {"candidate": "bad.sql", "control": "total.sql"}
        self.save()
        for sql in [
            "SELECT 0.30; SELECT 0.30",
            "DROP TABLE sales",
            "SELECT NULL",
            "SELECT TRUE",
            "SELECT '0.30'",
            "SELECT 0.30::DOUBLE",
            "SELECT 'NaN'::DOUBLE",
            "SELECT 1,2",
            "SELECT amount FROM sales",
            "SELECT 1 WHERE FALSE",
            "SELECT missing FROM sales",
            "SELECT COUNT(*) FROM read_csv_auto('fixture.csv')",
            "SELECT )",
        ]:
            with self.subTest(sql=sql):
                (self.root / "bad.sql").write_text(sql, encoding="utf-8")
                report = check(self.path)
                self.assertEqual(exit_code(report), 2)
                results = report["cases"][0]["results"]
                self.assertEqual(results["candidate"]["status"], "error")
                self.assertEqual(results["control"]["status"], "pass")

    def test_malformed_contract_emits_json_error(self):
        self.path.write_text('{"name":"bad","name":"oops"}', encoding="utf-8")
        output = StringIO()
        with redirect_stdout(output):
            code = main(["check", str(self.path), "--json"])
        self.assertEqual(code, 2)
        self.assertIn("Repeated field", json.loads(output.getvalue())["error"])
