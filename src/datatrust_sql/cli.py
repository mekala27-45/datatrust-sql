import argparse
import json
import sys

from .runner import check, exit_code


def main(argv=None):
    parser = argparse.ArgumentParser(prog="datatrust-sql")
    check_cmd = parser.add_subparsers(required=True).add_parser(
        "check", help="Run a local metric contract against synthetic fixtures"
    )
    check_cmd.add_argument("contract", help="Path to a JSON contract")
    check_cmd.add_argument(
        "--query", help="Use a single reviewed SQL file instead of the query list"
    )
    check_cmd.add_argument(
        "--json", action="store_true", help="Write a machine-readable report"
    )
    args = parser.parse_args(argv)
    try:
        report = check(args.contract, args.query)
    except (OSError, ValueError) as exc:
        if args.json:
            print(json.dumps({"error": str(exc)}))
        else:
            print(str(exc), file=sys.stderr)
        return 2
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(report["name"])
        for case in report["cases"]:
            if case["status"] == "invalid":
                print(f"INVALID  {case['id']}  {case['reason']}")
            for query, result in case["results"].items():
                note = result["reason"] or result["actual"]
                print(f"{result['status'].upper():7}  {case['id']}  {query}  {note}")
    return exit_code(report)
