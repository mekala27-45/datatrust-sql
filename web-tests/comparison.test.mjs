import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const file = name => readFileSync(new URL("../docs/" + name, import.meta.url), "utf8");
const { cents, money, compare, summarize, journal, balances, nextMismatch } = runInNewContext(
  file("app.js") + "\n({ cents, money, compare, summarize, journal, balances, nextMismatch })"
);

test("the selected fixture compares every query to the same expected value", () => {
  const query = {id: "bad"};
  const fixture = {
    expected: "75.00",
    results: {bad: {actual: "175.00", status: "fail"}, fixed: {actual: "75", status: "pass"}},
  };
  const rows = summarize({queries: [query, {id: "fixed"}], cases: [fixture]});
  assert.equal(rows[0].passes, 0);
  assert.equal(rows[0].results[0].delta, "+$100.00");
  assert.equal(rows[1].passes, 1);
  assert.equal(rows[1].results[0].delta, "$0.00");
});

test("a one-cent shortfall survives even for large amounts", () => {
  const delta = cents("120000000000000.01") - cents("120000000000000.02");
  assert.equal(money(delta, true), "−$0.01");
  assert.equal(money(cents("0.1")), "$0.10");
  assert.throws(() => cents("0.001"), /whole cents/);
});

test("a false success fails closed and a query error never becomes a zero", () => {
  const fixture = {expected: "10", results: {bad: {status: "pass", actual: "20"}}};
  assert.throws(() => compare(fixture, {id: "bad"}), /disagree/);
  fixture.results.bad = {status: "error", reason: "Unexpected result shape", actual: null};
  assert.equal(compare(fixture, {id: "bad"}).actual, "N/A");
  assert.equal(compare(fixture, {id: "bad"}).delta, "N/A");
});

test("published results agree with the comparison view and blocked rows stay separate", () => {
  const data = JSON.parse(file("report.json"));
  assert.ok(data.cases.length && data.invalid.length);
  const rows = summarize(data);
  assert.ok(rows.some(row => row.passes < data.cases.length));
  assert.ok(rows.some(row => row.passes === data.cases.length));
  for (const {query, results} of rows) {
    assert.equal(results.length, data.cases.length);
    assert.ok(query.sql.trim().length > 0);
    assert.ok(query.label.trim().length > 0);
  }
  for (const item of data.invalid) assert.ok(item.reason && item.label);
});

test("journal lines reproduce all 36 independently recorded totals", () => {
  const data = JSON.parse(file("report.json"));
  assert.equal(data.queries.length * data.cases.length, 36);
  for (const fixture of data.cases) {
    for (const query of data.queries) {
      const lines = journal(fixture, query);
      const expected = cents(fixture.expected);
      const actual = cents(fixture.results[query.id].actual);
      assert.equal(lines.reduce((sum, row) => sum + row.expected, 0n), expected);
      assert.equal(lines.reduce((sum, row) => sum + row.actual, 0n), actual);
      assert.equal(lines.reduce((sum, row) => sum + row.delta, 0n), actual - expected);
    }
  }
});

test("specific entries explain the duplicate, collapsed credit and late debit", () => {
  const data = JSON.parse(file("report.json"));
  const exceptions = (name, id) => journal(data.cases.find(f => f.id === name), {id})
    .filter(row => row.delta !== 0n);
  const [repeated] = exceptions("split", "naive");
  assert.equal(repeated.title, "Repeated sale #1");
  assert.match(repeated.detail, /refund #12/);
  assert.equal(repeated.delta, 10000n);
  assert.equal(exceptions("equal", "distinct")[0].delta, -5000n);
  assert.equal(exceptions("cutoff", "late")[0].delta, -2500n);
  assert.equal(exceptions("split", "correct").length, 0);
  assert.equal(exceptions("cents", "naive")[0].delta, 30n);
});

test("a corrupted explanation is rejected even when the pass status still agrees", () => {
  const fixture = JSON.parse(file("report.json")).cases[0];
  fixture.results.naive.actual = "174.99";
  assert.throws(() => journal(fixture, {id: "naive"}), /disagrees/);
  fixture.results.naive.status = "error";
  assert.equal(journal(fixture, {id: "naive"}).length, 0);
});

test("next mismatch skips passes, wraps at the end and respects the selected query", () => {
  const data = JSON.parse(file("report.json"));
  for (const {results} of summarize(data)) {
    const failed = results.flatMap((r,i) => r.status === "pass" ? [] : [i]);
    if (!failed.length) assert.equal(nextMismatch(results, 0), -1);
    failed.forEach((start,i) => assert.equal(nextMismatch(results, start), failed[(i+1) % failed.length]));
  }
});

test("running balances expose the first variance even if later entries cancel it", () => {
  const large = 9007199254740993n;
  const rows = balances([
    {expected: large, actual: large},
    {expected: 0n, actual: 10000n},
    {expected: -2500n, actual: -12500n}
  ]);
  assert.equal(rows[1].gap, 10000n);
  assert.equal(rows[2].gap, 0n);
  assert.equal(rows[2].actual, large - 2500n);
  assert.equal(balances([]).length, 0);
});

test("every reconstructed balance ends at the recorded totals", () => {
  const data = JSON.parse(file("report.json"));
  for (const fixture of data.cases) for (const query of data.queries) {
    const steps = balances(journal(fixture, query));
    if (!steps.length) continue;
    assert.equal(steps.at(-1).expected, cents(fixture.expected));
    assert.equal(steps.at(-1).actual, cents(fixture.results[query.id].actual));
  }
});
