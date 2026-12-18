"""Rebuild the public replay and the dbt seeds from reviewed local examples."""

import argparse
import csv
import io
import json
from decimal import Decimal
from pathlib import Path

from datatrust_sql import check, exit_code

ROOT = Path(__file__).resolve().parents[1]
EXAMPLE = ROOT / "examples" / "net-revenue"
METHODS = {
    "naive": (
        "Join refunds directly",
        "Each matching refund produces a row with the original sale amount.",
    ),
    "distinct": (
        "Sum distinct amounts",
        "Equal amounts collapse into a single value even when they belong to different sales.",
    ),
    "late": (
        "Group all refunds",
        "Each sale appears once, but later refunds can change the January report.",
    ),
    "correct": (
        "Filter, then group",
        "Apply the cutoff first. Group refunds by sale ID before joining them to paid sales.",
    ),
}


def reference(rows):
    paid = {
        key: Decimal(amount)
        for key, amount, status, day in rows["sales"]
        if status == "paid" and "2026-01-01" <= day < "2026-02-01"
    }
    for _, key, amount, day in rows["refunds"]:
        if key in paid and day < "2026-02-01":
            paid[key] -= Decimal(amount)
    return sum(paid.values(), Decimal("0.00"))


def make_report():
    contract = json.loads((EXAMPLE / "contract.json").read_text(encoding="utf-8"))
    report = check(EXAMPLE / "contract.json")
    rejected = check(EXAMPLE / "invalid.json")
    if exit_code(report) != 1 or exit_code(rejected) != 2:
        raise ValueError(
            "Expected control queries to fail and invalid fixtures to be rejected"
        )
    cases = []
    for case, run in zip(contract["cases"], report["cases"], strict=True):
        if case["id"] != run["id"] or reference(case["rows"]) != Decimal(
            case["expected"]
        ):
            raise ValueError(f"Reference discrepancy in {case['id']}")
        if run["results"]["correct"]["status"] != "pass":
            raise ValueError(f"Regression in {case['id']}")
        cases.append({**case, "results": run["results"]})

    invalid = []
    blocked = json.loads((EXAMPLE / "invalid.json").read_text(encoding="utf-8"))
    for case, run in zip(blocked["cases"], rejected["cases"], strict=True):
        if run["status"] != "invalid" or run["results"] or case["id"] != run["id"]:
            raise ValueError("Invalid inputs were evaluated")
        invalid.append({"label": case["label"], "reason": run["reason"]})

    queries = []
    for key, (label, note) in METHODS.items():
        sql = (EXAMPLE / contract["queries"][key]).read_text(encoding="utf-8").strip()
        queries.append({"id": key, "label": label, "sql": sql, "note": note})
    return {
        "metric": "Paid January 2026 sales less refunds on those sales through January 31.",
        "queries": queries,
        "cases": cases,
        "invalid": invalid,
    }


def csv_text(header, rows):
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\n")
    writer.writerow(header)
    writer.writerows(rows)
    return out.getvalue()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    data = make_report()
    cases = data["cases"]
    output = {"docs/report.json": json.dumps(data, ensure_ascii=False, indent=2) + "\n"}
    for table, columns in [
        ("sales", ["id", "amount", "status", "sold_on"]),
        ("refunds", ["id", "sale_id", "amount", "refunded_on"]),
    ]:
        output[f"dbt/seeds/{table}.csv"] = csv_text(
            ["scenario", *columns],
            ([c["id"], *row] for c in cases for row in c["rows"][table]),
        )
    output["dbt/seeds/expected.csv"] = csv_text(
        ["scenario", "expected"], ([c["id"], c["expected"]] for c in cases)
    )
    for path, value in output.items():
        dest = ROOT / path
        if args.check:
            if not dest.exists() or dest.read_text(encoding="utf-8") != value:
                raise SystemExit(f"Stale or missing evidence: {path}")
        else:
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(value, encoding="utf-8", newline="\n")
    for query in data["queries"]:
        passed = sum(c["results"][query["id"]]["status"] == "pass" for c in cases)
        print(f"{query['id']} {passed}/{len(cases)}")
    print(f"Rejected before scoring: {len(data['invalid'])}")


if __name__ == "__main__":
    main()
