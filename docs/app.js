"use strict";

// Keep cents exact even when totals exceed the precision of a JS number.
function cents(value) {
  const match = /^(-?)(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(value));
  if (!match) throw new Error("Expected an amount in whole cents");
  const [, sign, whole, fraction = ""] = match;
  return BigInt(sign + whole + fraction.padEnd(2, "0"));
}

function money(value, signed = false) {
  const n = value < 0n ? -value : value;
  const prefix = value < 0n ? "−" : signed && value > 0n ? "+" : "";
  return prefix + "$" + (n / 100n).toLocaleString("en-US") + "." + String(n % 100n).padStart(2, "0");
}

function compare(fixture, query) {
  const {actual, status, reason} = fixture.results[query.id];
  const expected = cents(fixture.expected);
  if (status === "error") {
    return {expected: money(expected), actual: "N/A", delta: "N/A", status, reason};
  }
  const value = cents(actual);
  const delta = value - expected;
  if (status !== (delta === 0n ? "pass" : "fail")) {
    throw new Error("The recorded status and totals disagree");
  }
  return {expected: money(expected), actual: money(value), delta: money(delta, true), status, reason};
}

function summarize(data) {
  if (!data.cases.length || !data.queries.length) throw new Error("Missing evidence");
  return data.queries.map(query => {
    const results = data.cases.map(fixture => compare(fixture, query));
    return {query, results, passes: results.filter(item => item.status === "pass").length};
  });
}

const el = id => document.getElementById(id);
function node(tag, label = "", style = "") {
  const item = document.createElement(tag);
  item.textContent = label;
  if (style) item.className = style;
  return item;
}

function ledger(name, labels, rows) {
  const scroll = node("div", "", "table-scroll");
  const table = node("table");
  table.createCaption().textContent = name + " · " + rows.length;
  const header = table.createTHead().insertRow();
  const body = table.createTBody();
  for (const label of labels) {
    const th = node("th", label, label === "Amount" ? "numeric" : "");
    th.scope = "col";
    header.append(th);
  }
  for (const row of rows) {
    const tr = body.insertRow();
    for (const [i, item] of row.entries()) {
      const amount = labels[i] === "Amount";
      tr.append(node("td", amount ? money(cents(item)) : item, amount ? "numeric" : ""));
    }
  }
  if (rows.length === 0) {
    const empty = body.insertRow().insertCell();
    empty.colSpan = labels.length;
    empty.textContent = "No rows";
  }
  scroll.append(table);
  return scroll;
}

// This attribution is specific to the four supplied SQL statements. Rebuild
// both sides independently and refuse an explanation that misses either sum.
function journal(fixture, query) {
  const result = fixture.results[query.id];
  if (result.status === "error") return [];
  if (!["naive", "distinct", "late", "correct"].includes(query.id)) {
    throw new Error("Unknown accounting method");
  }
  const lines = [];
  const seen = new Map();
  const cutoff = "2026-02-01";
  const add = (title, detail, expected, actual, note) => {
    lines.push({title, detail, expected, actual, delta: actual - expected, note});
  };

  for (const [id, total, status, sold] of fixture.rows.sales) {
    const amount = cents(total);
    const paid = status === "paid" && sold >= "2026-01-01" && sold < cutoff;
    const duplicate = paid && query.id === "distinct" && seen.has(amount);
    let note = "This paid sale belongs in January. Count its full amount once.";
    if (status !== "paid") {
      note = "The status “" + status + "” does not match the required lowercase value “paid”.";
    } else if (!paid) {
      note = "This sale falls outside January. Any associated refunds also stay out.";
    } else if (duplicate) {
      note = "Sale #" + seen.get(amount) + " has the same price. SUM(DISTINCT) keeps one amount for both transactions. The worksheet assigns that credit to the first sale.";
    }
    add("Sale #" + id, sold + " · " + money(amount), paid ? amount : 0n,
      paid && !duplicate ? amount : 0n, note);
    if (paid && !seen.has(amount)) seen.set(amount, id);

    let matched = 0;
    for (const [refund, owner, value, date] of fixture.rows.refunds) {
      if (owner !== id) continue;
      const inPeriod = paid && date < cutoff;
      const charged = inPeriod || (paid && query.id === "late");
      const debit = cents(value);
      if (inPeriod && matched > 0 && query.id === "naive") {
        add("Repeated sale #" + id, "From refund #" + refund, 0n, amount,
          "Refund #" + refund + " creates another joined row for sale #" + id + ". The query adds the original " + money(amount) + " again. Group refunds by sale ID before joining.");
      }
      if (inPeriod) matched++;
      let reason = "Subtract this refund from sale #" + id + " once. Both the sale and the refund qualify.";
      if (!paid) {
        reason = "Sale #" + id + " is outside this report. The refund follows that sale.";
      } else if (!inPeriod) {
        reason = "This refund on sale #" + id + " arrived after January 31. " +
          (charged ? "Grouping every refund before applying the cutoff reduces January revenue." : "Both totals leave it out.");
      }
      add("Refund #" + refund, date + " · Sale #" + id, inPeriod ? -debit : 0n,
        charged ? -debit : 0n, reason);
    }
  }
  const sum = key => lines.reduce((total, line) => total + line[key], 0n);
  if (sum("expected") !== cents(fixture.expected) || sum("actual") !== cents(result.actual)) {
    throw new Error("Journal disagrees with the recorded totals");
  }
  return lines;
}

// Walk in worksheet order, retaining integer cents for every prefix.
function balances(lines) {
  let expected = 0n;
  let actual = 0n;
  return lines.map(line => {
    expected += line.expected;
    actual += line.actual;
    return {expected, actual, gap: actual - expected};
  });
}

function nextMismatch(results, current) {
  for (let step = 1; step <= results.length; step++) {
    const index = (current + step) % results.length;
    if (results[index].status !== "pass") return index;
  }
  return -1;
}

function start(data) {
  const trials = summarize(data);
  const journals = trials.map(({query}) => data.cases.map(fixture => journal(fixture, query)));
  let selected = 0;
  let active = 0;
  let previous = 0;
  const reference = trials.findIndex(trial => trial.query.id === "correct");
  el("metric").textContent = data.metric;
  const choose = (title, style, handler) => {
    const button = node("button", title, style);
    button.type = "button";
    button.addEventListener("click", handler);
    return button;
  };
  const queryButtons = trials.map(({query, results, passes}, index) => {
    const button = choose("", "query", () => { selected = index; update(); });
    button.append(node("span", query.label), node("small", passes + "/" + results.length + " passed"));
    return button;
  });
  el("queries").replaceChildren(...queryButtons);
  const picker = el("case-picker");
  const options = data.cases.map(() => node("option"));
  picker.replaceChildren(...options);
  picker.onchange = () => { active = picker.selectedIndex; update(); };
  el("next-mismatch").onclick = () => {
    const next = nextMismatch(trials[selected].results, active);
    if (next !== -1) { active = next; update(); }
  };
  el("compare-fix").onclick = () => {
    if (selected === reference) selected = previous;
    else { previous = selected; selected = reference; }
    update();
  };
  const table = node("table", "", "matrix");
  const heading = table.createTHead().insertRow();
  for (const title of ["Test case", ...trials.map(t => t.query.label)]) {
    const th = node("th", title);
    th.scope = "col";
    heading.append(th);
  }
  const tbody = table.createTBody();
  const cells = data.cases.map((fixture, i) => {
    const row = tbody.insertRow();
    const label = node("th", fixture.label);
    label.scope = "row";
    row.append(label);
    return trials.map(({query, results}, j) => {
      const result = results[i];
      const button = choose(result.status === "pass" ? "✓" : result.delta, result.status, () => {
        selected = j;
        active = i;
        update();
        queryButtons[j].focus({preventScroll: true});
        el("queries").scrollIntoView({block: "start"});
      });
      button.setAttribute("aria-label", [fixture.label, query.label, result.status, result.delta].join(", "));
      button.append(node("small", query.label));
      row.insertCell().append(button);
      return button;
    });
  });
  el("cases").append(table);

  function drawEntries(lines, error) {
    const body = el("entries");
    const memo = el("entry-note");
    body.replaceChildren();
    const slider = el("line-at");
    slider.oninput = null;
    el("running").hidden = !lines.length;
    const totals = balances(lines);
    slider.max = String(lines.length || 1);
    slider.disabled = lines.length < 2;
    if (!lines.length) {
      const cell = body.insertRow().insertCell();
      cell.colSpan = 4;
      cell.textContent = error ? "No numeric result" : "No transactions";
      memo.textContent = error || "An empty month reconciles to zero.";
      return;
    }
    function select(index) {
      buttons.forEach((button, i) => {
        button.setAttribute("aria-pressed", String(index === i));
        body.rows[i].classList.toggle("selected", index === i);
      });
      const line = lines[index];
      const point = totals[index];
      slider.value = String(index + 1);
      const count = "Entry " + (index + 1) + " of " + lines.length;
      el("line-number").textContent = count;
      el("running-expected").textContent = money(point.expected);
      el("running-actual").textContent = money(point.actual);
      el("running-gap").textContent = money(point.gap, true);
      el("running-gap").classList.toggle("exceptional", point.gap !== 0n);
      el("line-detail").textContent = "Through " + line.title + " in worksheet order. Move the slider to review each entry.";
      slider.setAttribute("aria-valuetext", count + ", " + line.title + ", expected " +
        money(point.expected) + ", query " + money(point.actual) + ", gap " + money(point.gap, true));
      memo.replaceChildren(node("strong", line.title + " · " + line.detail), node("p", line.note));
    }
    const buttons = lines.map((line, i) => {
      const tr = body.insertRow();
      tr.classList.toggle("exception", line.delta !== 0n);
      const th = node("th");
      th.scope = "row";
      const button = choose(line.title, "entry", () => select(i));
      button.setAttribute("aria-controls", "entry-note");
      button.append(node("small", line.detail));
      th.append(button);
      tr.append(th);
      for (const key of ["expected", "actual", "delta"]) {
        const value = line[key];
        tr.append(node("td", value === 0n ? "·" : money(value, key === "delta")));
        if (value === 0n) tr.lastElementChild.setAttribute("aria-label", "Zero dollars");
      }
      return button;
    });
    slider.oninput = () => select(slider.valueAsNumber - 1);
    const firstGap = lines.findIndex(line => line.delta !== 0n);
    select(firstGap < 0 ? lines.length - 1 : firstGap);
  }
  function update() {
    const {query, results} = trials[selected];
    const fixture = data.cases[active];
    const result = results[active];
    queryButtons.forEach((button, i) => button.setAttribute("aria-pressed", String(i === selected)));
    cells.forEach((row, i) => {
      row.forEach((button, j) => button.setAttribute("aria-pressed", String(i === active && j === selected)));
      options[i].textContent = data.cases[i].label + " · " + results[i].status;
    });
    picker.selectedIndex = active;
    const next = nextMismatch(results, active);
    el("next-mismatch").disabled = next === -1;
    el("next-mismatch").textContent = next === -1 ? "All cases match" : "Next mismatch →";
    el("compare-fix").textContent = selected === reference
      ? "Return to " + trials[previous].query.label : "Compare with grouped fix →";
    el("case-title").textContent = fixture.label;
    el("verdict").textContent = result.status === "pass" ? "Balanced" :
      result.status === "error" ? "Query error" : "Out of balance";
    el("verdict").className = result.status;
    for (const name of ["expected", "actual", "delta"]) el(name).textContent = result[name];
    el("delta").classList.toggle("ok", result.status === "pass");
    el("case-note").textContent = fixture.note;
    el("reason").hidden = !result.reason;
    el("reason").textContent = result.reason || "";
    el("method").textContent = query.label;
    el("method-note").textContent = query.note;
    el("code").textContent = query.sql;
    drawEntries(journals[selected][active], result.status === "error" ? result.reason || "Query error" : "");
    el("ledger").replaceChildren(
      ledger("Sales", ["ID", "Amount", "Status", "Sold on"], fixture.rows.sales),
      ledger("Refunds", ["ID", "Sale ID", "Amount", "Refunded on"], fixture.rows.refunds)
    );
  }
  function showQuery(show) {
    el("data-view").setAttribute("aria-pressed", String(!show));
    el("query-view").setAttribute("aria-pressed", String(show));
    el("ledger").hidden = show;
    el("statement").hidden = !show;
  }
  el("data-view").onclick = () => showQuery(false);
  el("query-view").onclick = () => showQuery(true);
  el("quality-title").textContent = "Rejected inputs · " + data.invalid.length + " blocked before SQL ran";
  for (const item of data.invalid) {
    const entry = node("li");
    entry.append(node("strong", item.label), document.createTextNode(item.reason));
    el("rejected").append(entry);
  }
  update();
  el("lab").hidden = false;
  el("loading").hidden = true;
}

if (typeof document !== "undefined") {
  for (const button of document.querySelectorAll("[data-copy]")) {
    const initial = button.textContent;
    let timer;
    button.setAttribute("aria-live", "polite");
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(el(button.dataset.copy).textContent);
        button.textContent = "Copied";
      } catch {
        button.textContent = "Select the text above to copy";
      }
      clearTimeout(timer);
      timer = setTimeout(() => { button.textContent = initial; }, 2200);
    });
  }
  fetch("./report.json")
    .then(response => {
      if (!response.ok) throw new Error("Could not retrieve report");
      return response.json();
    })
    .then(start)
    .catch(() => {
      el("loading").textContent = "The report is unavailable or inconsistent. Run the checks locally to inspect the results.";
    });
}
