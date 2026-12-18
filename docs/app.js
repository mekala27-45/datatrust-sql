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

function start(data) {
  const trials = summarize(data);
  let selected = 0;
  let active = 0;
  el("metric").textContent = data.metric;
  const choose = (title, style, handler) => {
    const button = node("button", title, style);
    button.addEventListener("click", handler);
    return button;
  };
  const queryButtons = trials.map(({query, results, passes}, index) => {
    const button = choose("", "query", () => { selected = index; update(); });
    const marks = node("span", "", "marks");
    marks.setAttribute("aria-hidden", "true");
    for (const result of results) {
      marks.append(node("span", "", result.status === "pass" ? "ok" : ""));
    }
    button.append(node("span", query.label, "query-title"),
      node("span", passes + "/" + results.length + " passed", "score"), marks);
    return button;
  });
  const caseButtons = data.cases.map((fixture, index) => {
    const button = choose("", "case", () => { active = index; update(); });
    button.append(node("span", fixture.label), node("span"));
    return button;
  });
  el("queries").replaceChildren(...queryButtons);
  el("cases").replaceChildren(...caseButtons);
  const picker = el("case-picker");
  const options = data.cases.map(() => node("option"));
  picker.replaceChildren(...options);
  picker.onchange = () => { active = picker.selectedIndex; update(); };
  function badge(element, status) {
    element.textContent = status;
    element.className = status === "pass" ? "badge ok" : "badge";
  }
  function update() {
    const {query, results} = trials[selected];
    const fixture = data.cases[active];
    const result = results[active];
    queryButtons.forEach((button, i) => button.setAttribute("aria-pressed", String(i === selected)));
    caseButtons.forEach((button, i) => {
      button.setAttribute("aria-pressed", String(i === active));
      badge(button.lastElementChild, results[i].status);
      options[i].textContent = data.cases[i].label + " · " + results[i].status;
    });
    picker.selectedIndex = active;
    el("case-title").textContent = fixture.label;
    badge(el("verdict"), result.status);
    for (const name of ["expected", "actual", "delta"]) el(name).textContent = result[name];
    el("delta").classList.toggle("ok", result.status === "pass");
    el("case-note").textContent = fixture.note;
    el("reason").hidden = !result.reason;
    el("reason").textContent = result.reason || "";
    el("method").textContent = query.label;
    el("method-note").textContent = query.note;
    el("code").textContent = query.sql;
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
