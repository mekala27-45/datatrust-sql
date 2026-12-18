"""Validate the schema and examples before evaluating a metric."""

import json
import re
from datetime import date
from decimal import Decimal, InvalidOperation
from pathlib import Path


def _mapping(value, field):
    if not isinstance(value, dict) or not value:
        raise ValueError(f"{field} must be a nonempty object")
    return value


def _unique(pairs):
    result = {}
    for key, val in pairs:
        if key in result:
            raise ValueError(f"Repeated field {key!r}")
        result[key] = val
    return result


def _identifiers(mapping, field):
    seen = set()
    for name in _mapping(mapping, field):
        if not re.fullmatch(r"[A-Za-z_][A-Za-z_0-9]*", name) or name.lower() in seen:
            raise ValueError(f"Invalid or ambiguous {field} name {name!r}")
        seen.add(name.lower())


def _validate_schema(tables):
    _identifiers(tables, "table")
    for table, spec in tables.items():
        columns = _mapping(spec, table).get("columns")
        _identifiers(columns, "column")
        pk = spec.get("primary_key")
        if not isinstance(pk, str) or pk not in columns:
            raise ValueError(f"{table} requires a declared primary key column")
        for col, kind in columns.items():
            if not isinstance(kind, str) or not kind:
                raise ValueError(f"{table}.{col} requires a type")
            if kind in ("INTEGER", "BIGINT", "DATE", "VARCHAR", "BOOLEAN"):
                continue
            match = re.fullmatch(r"DECIMAL\(([1-9]\d?),\s*(\d{1,2})\)", kind)
            if not match or not 0 <= int(match[2]) <= int(match[1]) <= 38:
                raise ValueError(f"Unsupported type on {table}.{col}")
        refs = spec.get("references", {})
        if refs != {}:
            _mapping(refs, f"{table}.references")
        for col, target in refs.items():
            parent, _, key = str(target).partition(".")
            ref = _mapping(tables.get(parent), f"reference {target}")
            if (
                col not in columns
                or ref.get("primary_key") != key
                or _mapping(ref.get("columns"), parent).get(key) != columns[col]
            ):
                raise ValueError(f"Invalid reference {table}.{col} to {target}")


def load(path: Path, query: Path | None):
    data = _mapping(
        json.loads(
            path.read_text(encoding="utf-8-sig"),
            object_pairs_hook=_unique,
            parse_float=Decimal,
        ),
        "contract",
    )
    if not isinstance(data.get("name"), str) or not data["name"].strip():
        raise ValueError("Contract needs a name")
    _validate_schema(data.get("tables"))
    cases = data.get("cases")
    if not isinstance(cases, list) or not cases:
        raise ValueError("Declare at least one case")
    seen = set()
    for case in cases:
        key = _mapping(case, "case").get("id")
        if not isinstance(key, str) or not key.strip() or key in seen:
            raise ValueError("Cases require unique, nonempty string ids")
        seen.add(key)
    if query is not None:
        files = {query.stem: query}
    else:
        files = {}
        for key, filename in _mapping(data.get("queries"), "queries").items():
            if not key.strip() or not isinstance(filename, str) or not filename.strip():
                raise ValueError("Supply a query name and relative SQL path")
            sql_file = (path.parent / filename).resolve()
            if Path(filename).is_absolute() or not sql_file.is_relative_to(
                path.parent.resolve()
            ):
                raise ValueError("Contract queries must stay in the contract directory")
            files[key] = sql_file
    return data, {
        key: file.read_text(encoding="utf-8-sig") for key, file in files.items()
    }


def number(value):
    if isinstance(value, str) and not re.fullmatch(
        r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?", value
    ):
        raise ValueError("Expected a finite decimal or integer")
    try:
        if not isinstance(value, bool) and isinstance(value, (int, str, Decimal)):
            num = Decimal(value)
            if (
                num.is_finite()
                and num.adjusted() < 76
                and num.as_tuple().exponent >= -76
            ):
                return num
    except InvalidOperation:
        pass
    raise ValueError("Expected a finite decimal or integer")


def _cell(value, kind):
    if value is None:
        raise ValueError("missing value")
    if kind == "VARCHAR" and isinstance(value, str) and value.strip():
        return value
    if kind == "BOOLEAN" and type(value) is bool:
        return value
    if kind in ("INTEGER", "BIGINT") and type(value) is int:
        bound = 2 ** (31 if kind == "INTEGER" else 63)
        if -bound <= value < bound:
            return value
    if (
        kind == "DATE"
        and isinstance(value, str)
        and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value)
    ):
        return date.fromisoformat(value)
    if kind.startswith("DECIMAL"):
        precision, scale = map(int, kind[8:-1].split(","))
        num = number(value)
        if num.as_tuple().exponent >= -scale and (
            not num or num.adjusted() < precision - scale
        ):
            # Bind 1E+2 as a coefficient of 100 rather than 1 on DuckDB 1.5.
            return Decimal(format(num, "f"))
    raise ValueError(f"invalid {kind} value")


def validated_rows(tables, rows):
    """Return typed rows with all key checks performed before running SQL."""
    if not isinstance(rows, dict) or rows.keys() != tables.keys():
        raise ValueError("Each case must supply exactly the declared tables")
    parsed, keys = {}, {}
    for table, spec in tables.items():
        cols = spec["columns"]
        pk_index = list(cols).index(spec["primary_key"])
        if not isinstance(rows[table], list) or any(
            not isinstance(row, list) for row in rows[table]
        ):
            raise ValueError(f"{table} requires a list of rows")
        parsed[table], keys[table] = [], set()
        for index, raw in enumerate(rows[table], start=1):
            if len(raw) != len(cols):
                raise ValueError(f"{table} row {index} needs {len(cols)} fields")
            values = []
            for (col, kind), value in zip(cols.items(), raw, strict=True):
                try:
                    values.append(_cell(value, kind))
                except ValueError as exc:
                    raise ValueError(f"{table}.{col} row {index}: {exc}") from exc
            key = values[pk_index]
            if key in keys[table]:
                raise ValueError(
                    f"Duplicate {table}.{spec['primary_key']} key at row {index}"
                )
            keys[table].add(key)
            parsed[table].append(values)
    for table, spec in tables.items():
        for col, target in spec.get("references", {}).items():
            ix = list(spec["columns"]).index(col)
            parent = target.split(".")[0]
            for index, row in enumerate(parsed[table], start=1):
                if row[ix] not in keys[parent]:
                    raise ValueError(
                        f"{table}.{col} row {index} has no matching {target}"
                    )
    return parsed
