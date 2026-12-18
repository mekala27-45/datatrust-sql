"""Run trusted, local metric queries. The SQL filters are not a sandbox."""

from decimal import Decimal
from pathlib import Path

import duckdb
import sqlglot
from sqlglot import exp

from .fixtures import load, number, validated_rows

_CONFIG = {
    "enable_external_access": "false",
    "autoinstall_known_extensions": "false",
    "autoload_known_extensions": "false",
    "lock_configuration": "true",
    "threads": "1",
    "memory_limit": "256MB",
}


def _seed(db, tables, rows):
    for table, spec in tables.items():
        # Names and type declarations have already passed the schema allowlist.
        columns = ", ".join(
            f'"{name}" {kind}' for name, kind in spec["columns"].items()
        )
        db.execute(f'CREATE TABLE "{table}" ({columns})')
        if rows[table]:
            slots = ", ".join("?" for _ in spec["columns"])
            db.executemany(f'INSERT INTO "{table}" VALUES ({slots})', rows[table])


def _scalar(db, sql):
    statements = db.extract_statements(sql)
    if len(statements) != 1 or statements[0].type != duckdb.StatementType.SELECT:
        raise ValueError("Expected a single SELECT statement")
    trees = [
        node
        for node in sqlglot.parse(sql, dialect="duckdb")
        if node is not None and not isinstance(node, exp.Semicolon)
    ]
    if (
        len(trees) != 1
        or not isinstance(trees[0], exp.Query)
        or trees[0].find(exp.Into)
    ):
        raise ValueError("Expected a read-only query")
    rows = db.execute(sql).fetchmany(2)
    if len(rows) != 1 or len(rows[0]) != 1:
        raise ValueError("Expected exactly one row and one column")
    value = rows[0][0]
    if type(value) not in (int, Decimal):
        raise ValueError("Return a non-null exact numeric value (INTEGER or DECIMAL)")
    return number(value)


def _result(db, sql, expected):
    try:
        actual = _scalar(db, sql)
    except (duckdb.Error, sqlglot.errors.SqlglotError, ValueError) as exc:
        return {"actual": None, "status": "error", "reason": str(exc).splitlines()[0]}
    return {
        "actual": format(actual, "f"),
        "status": "pass" if actual == expected else "fail",
        "reason": None
        if actual == expected
        else f"Expected {expected:f}, got {actual:f}",
    }


def check(path: str | Path, query: str | Path | None = None) -> dict:
    """Run a contract, optionally replacing all named queries with one SQL file."""
    data, queries = load(Path(path), None if query is None else Path(query))
    tables = data["tables"]
    cases = []
    for case in data["cases"]:
        entry = {"id": case["id"], "status": "valid", "reason": None, "results": {}}
        cases.append(entry)
        try:
            expected = number(case.get("expected"))
            entry["expected"] = format(expected, "f")
            rows = validated_rows(tables, case.get("rows"))
            with duckdb.connect(":memory:", config=_CONFIG) as db:
                _seed(db, tables, rows)
                entry["results"] = {
                    key: _result(db, sql, expected) for key, sql in queries.items()
                }
        except (ValueError, duckdb.Error) as exc:
            entry.update(status="invalid", reason=str(exc).splitlines()[0])
    return {"name": data["name"], "cases": cases}


def exit_code(report: dict) -> int:
    """0 means pass, 1 means a discrepancy, and 2 means invalid evidence or SQL."""
    code = 0
    for case in report["cases"]:
        if case["status"] == "invalid":
            return 2
        for result in case["results"].values():
            if result["status"] == "error":
                return 2
            if result["status"] == "fail":
                code = 1
    return code
