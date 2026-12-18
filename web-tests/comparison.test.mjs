import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const file = name => readFileSync(new URL("../docs/" + name, import.meta.url), "utf8");
const { cents, money, compare, summarize } = runInNewContext(
  file("app.js") + "\n({ cents, money, compare, summarize })"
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
