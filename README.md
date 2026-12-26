# DataTrust SQL

**A $100 sale with two refunds of $10 and $15 should leave $75. A plausible query reports $175.** It joins the sale to both refunds, then adds the original $100 twice.

Use **Running balances** to step through the worksheet. The slider opens at the first differing entry, or at the last entry when every line agrees. The intermediate values explain the recorded totals in worksheet order. They do not represent DuckDB’s physical execution order.

[Explore the results](https://mekala27-45.github.io/datatrust-sql/) · [Get the Python package](https://github.com/mekala27-45/datatrust-sql/releases/latest) · [Inspect the SQL](examples/net-revenue/) · [Read the recorded results](docs/report.json) · [Check CI](https://github.com/mekala27-45/datatrust-sql/actions)

DataTrust SQL checks whether a query calculates the business metric you meant. Give it a small set of tables, example rows and expected totals. It validates the inputs, loads each example into a fresh DuckDB database and compares the answer exactly. A wrong total and a broken dataset produce different exit codes.

## Try the example

From this repository in a fresh Python 3.11 or 3.12 environment, run the reference query.

```sh
python -m pip install .
datatrust-sql check examples/net-revenue/contract.json --query examples/net-revenue/correct.sql
```

To see what goes wrong, run the same command without `--query`. This checks all four candidates, including the deliberately flawed ones. Exit code 1 is expected for that comparison. Add `--json` for structured output.

## Which mistakes survive a simple test?

The metric covers sales marked `paid` in January 2026, less refunds recorded on those sales before February 1. December sales stay out, even when refunded in January. All examples use synthetic dollars in a single currency.

| Query | Cases passed | Where it breaks |
| --- | ---: | --- |
| [Join refunds directly](examples/net-revenue/naive.sql) | 6/9 | Two refunds duplicate the sale. The total jumps from $75 to $175. |
| [Sum distinct sale amounts](examples/net-revenue/distinct.sql) | 7/9 | Two different $50 sales collapse into one. After a $10 refund, the query reports $40 instead of $90. |
| [Group all refunds](examples/net-revenue/late.sql) | 7/9 | A February refund reduces January revenue by $25. |
| [Filter refunds before grouping](examples/net-revenue/correct.sql) | 9/9 | Passes these examples. New business rules need new cases. |

All four return $19.91 on a single $24.90 sale with one $4.99 refund. The split, tied and cutoff cases distinguish them. The [four invalid fixtures](examples/net-revenue/invalid.json) have an unknown sale, duplicate key, missing amount or fraction of a cent. They never receive a SQL score.

Gemini supplied the four SQL candidates in response to prompts asking for three specific mistakes and a corrected query. The queries were formatted for readability. The results measure these fixed examples, not general model accuracy. The [replay script](scripts/replay.py) checks each valid expected total against a separate Python decimal calculation. No model call is needed to rerun it.

## Check your own metric

Copy [the example contract](examples/net-revenue/contract.json). Give each table its columns in row order, a primary key and any references to another table's primary key. Each scenario supplies all tables, including empty ones, and an expected exact number. Use quoted decimal strings for amounts. Query filenames in the contract are relative to its directory.

```json
{
  "name": "Posted credits",
  "tables": {
    "credits": {
      "columns": {"id": "INTEGER", "amount": "DECIMAL(14,2)"},
      "primary_key": "id"
    }
  },
  "queries": {"total": "total.sql"},
  "cases": [
    {"id": "tie", "rows": {"credits": [[1, "2.50"], [2, "2.50"]]}, "expected": "5.00"},
    {"id": "empty", "rows": {"credits": []}, "expected": "0.00"}
  ]
}
```

Save this as `credits.json`. Save `SELECT COALESCE(SUM(amount), 0) FROM credits` as `total.sql` beside it. Run `datatrust-sql check credits.json`. Changing the sum to `SUM(DISTINCT amount)` should fail the tie case.

Supported types are INTEGER, BIGINT, DECIMAL(p,s), DATE, BOOLEAN and nonblank VARCHAR. Inputs must be complete. A query must return a single non-null integer or DECIMAL value. Rounding rules belong in the metric definition.

| Exit | Meaning | Action |
| ---: | --- | --- |
| 0 | Every checked total matches | Continue to the next check. |
| 1 | A valid query returned a different total | Inspect the failing example. |
| 2 | Invalid inputs, malformed contract or query error | Repair the evidence or query before scoring. |

## How it works

```mermaid
flowchart TD
    C[Metric contract] --> V{Validate rows and keys}
    V -->|Invalid| B[Reject fixture]
    V -->|Valid| D[Fresh DuckDB database]
    Q[Reviewed SQL] --> D
    D --> E[Compare exact totals]
    C --> P[Independent Python calculation]
    P --> E
    E --> R[Recorded browser replay]
    P --> S[Checked seed files]
    S --> M[dbt model and reconciliation tests]
```

The Python checker accepts other contracts. The reference calculation, dbt project and demo are specific to the included revenue example. The [dbt model](dbt/models/january_net_revenue.sql) keeps scenario IDs in its joins so that reusing sale IDs across examples cannot multiply the totals. The browser reads recorded evidence. It sends no queries to a remote database.

## Reproduce the checks

```sh
python -m unittest discover -s tests -v
python scripts/replay.py --check
node --test web-tests/comparison.test.mjs
```

Use Node 22 for the browser logic tests. To rebuild the checked-in report and CSV seeds after reviewing a fixture change, run `python scripts/replay.py` and inspect the diff.

For a dbt comparison, use Python 3.12 and a fresh checkout.

```sh
python -m pip install ".[dbt]" "dbt-core>=1.10,<2"
cd dbt
dbt build --profiles-dir .
```

## Limits

Use reviewed local SQL and synthetic data. The checker restricts statement shape and disables external access and extension loading. It is not an isolation boundary for untrusted SQL. A passing result says nothing about business rules that the examples omit. For instance, a chargeback policy or a second currency would need its own specification.

This builds on [Northstar's payment checks](https://mekala27-45.github.io/northstar/sql-check/) by moving the validation into a reusable command. See [DuckDB's execution guidance](https://duckdb.org/docs/stable/operations_manual/securing_duckdb/overview) and [dbt data tests](https://docs.getdbt.com/docs/build/data-tests) for related design decisions.

[Apache License 2.0](LICENSE)
