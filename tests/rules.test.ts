import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { canonical, createLedger, digest, report, restore, verifyIntegrity } from "../src/index.ts";
import type { Book, Edit, Ledger, Line } from "../src/index.ts";
import { compare, sha256 } from "../src/canonical.ts";
import { book, commit, entry, posting, refused, usd, usdBook, value, workflow } from "./support.ts";

const eur = (account: string, side: "D" | "C", units: string, booked: string, n: string, d: string, more = {}): Line => ({
  account,
  side,
  currency: "EUR",
  units,
  booked,
  rate: { n, d, source: "agreed", date: "2026-01-16" },
  ...more,
});
const account = (id: string, code: string, type: Book["accounts"][number]["type"], ...currencies: string[]): Edit => ({
  op: "openAccount",
  account: { id, code, path: `Any:${id}`, type, currencies },
});

test("the USD card: funding, sale, split expense, refund and correction", () => {
  const start = value(createLedger(usdBook()));
  const { ledger } = commit(start, [
    entry("fund", "2026-01-02", usd("cash", "D", "500.00"), usd("capital", "C", "500.00")),
    entry("sale", "2026-01-05", usd("cash", "D", "80.00"), usd("sales", "C", "80.00")),
    entry("trip", "2026-01-08", usd("travel", "D", "12.00"), usd("supplies", "D", "8.00"), usd("cash", "C", "20.00")),
    entry("refund", "2026-01-09", usd("sales", "D", "5.00"), usd("cash", "C", "5.00")),
  ]);
  const facts = (from: Ledger) => {
    const { assets, income, expense, profit, equity } = value(report(from, "2026-01"));
    return { assets, income, expense, profit, equity };
  };
  assert.deepEqual(facts(ledger), { assets: "555.00", income: "75.00", expense: "20.00", profit: "55.00", equity: "555.00" });

  const fix = (travel: string): Edit => ({
    op: "correct",
    reverse: { op: "reverse", target: "trip", date: "2026-01-10", reason: "Supplies were 6.00" },
    replacement: entry("trip-2", "2026-01-10", usd("travel", "D", travel), usd("supplies", "D", "6.00"), usd("cash", "C", "18.00")).entry,
  });
  refused(ledger, [fix("12.01")], "Unbalanced");
  const fixed = commit(ledger, [fix("12.00")]);
  assert.deepEqual(facts(fixed.ledger), { assets: "557.00", income: "75.00", expense: "18.00", profit: "57.00", equity: "557.00" });
  assert.equal(fixed.ledger.records.at(-1)!.replaces, "trip");
  assert.equal(fixed.ledger.records.at(-2)!.reverses, "trip");
  assert.deepEqual(facts(commit(fixed.ledger, fixed.change.previous!).ledger), facts(ledger));
});

test("prior earnings move once at the fiscal boundary", () => {
  const { ledger } = commit(value(createLedger(usdBook({ firstPeriod: "2025-12" }))), [
    entry("dec", "2025-12-31", usd("cash", "D", "40.00"), usd("sales", "C", "40.00")),
    entry("jan", "2026-01-01", usd("cash", "D", "10.00"), usd("sales", "C", "10.00")),
  ]);
  const jan = value(report(ledger, "2026-01"));
  assert.deepEqual([jan.priorEarnings, jan.yearProfit, jan.equity, jan.assets], ["40.00", "10.00", "50.00", "50.00"]);

  const april = commit(value(createLedger(usdBook({ fiscalStartMonth: 4 }))), [
    entry("mar", "2026-03-31", usd("cash", "D", "7.00"), usd("sales", "C", "7.00")),
    entry("apr", "2026-04-01", usd("cash", "D", "3.00"), usd("sales", "C", "3.00")),
  ]).ledger;
  assert.deepEqual(
    ["2026-03", "2026-04", "2027-03"].map((period) => {
      const { priorEarnings, yearProfit, equity } = value(report(april, period));
      return [priorEarnings, yearProfit, equity];
    }),
    [["0.00", "7.00", "7.00"], ["7.00", "3.00", "10.00"], ["7.00", "3.00", "10.00"]],
  );
});

test("a foreign bill settles against the liability it carries, with a loss", () => {
  const { ledger } = commit(value(createLedger(book)), [
    account("ap", "2100", "liability", "EUR"),
    account("rent", "5200", "expense", "EUR", "USD"),
    entry("bill", "2026-01-10", eur("rent", "D", "50.00", "55.00", "11", "10"), eur("ap", "C", "50.00", "55.00", "11", "10")),
    entry("paid", "2026-01-20", eur("ap", "D", "50.00", "55.00", "11", "10", { carrying: { entry: "bill", line: 2 } }),
      { ...usd("fx", "D", "1.50"), kind: "realizedFx" }, usd("cash", "C", "56.50")),
  ]);
  const jan = value(report(ledger, "2026-01"));
  assert.deepEqual([jan.liabilities, jan.assets, jan.profit], ["0.00", "-56.50", "-56.50"]);
});

test("a settlement must release the whole identified line at its own basis, once", () => {
  const { t2, t3 } = workflow();
  const pay = (change: (line: ReturnType<typeof posting>["lines"][number]) => void) => {
    const next = posting(2);
    change(next.lines[1]!);
    return [{ op: "post", entry: next }];
  };
  refused(t2.ledger, pay((line) => (line.carrying = { entry: "inv", line: 2 })), "BasisMismatch");
  refused(t2.ledger, pay((line) => (line.carrying = { entry: "inv", line: 3 })), "MissingBasis");
  refused(t2.ledger, pay((line) => (line.carrying = { entry: "gone", line: 1 })), "MissingBasis");
  refused(t2.ledger, pay((line) => Object.assign(line, { units: "50.00", booked: "55.00" })), "BasisMismatch");
  refused(t2.ledger, pay((line) => Object.assign(line, { booked: "112.00", rate: { ...line.rate, n: "28", d: "25" } })), "BasisMismatch");
  const twice = { ...posting(2), id: "pay-2", source: "bank:659" };
  assert.equal(refused(t3.ledger, [{ op: "post", entry: twice }], "AlreadySettled").details?.settledBy, "pay");
  refused(t3.ledger, [{ op: "reverse", target: "inv", date: "2026-02-07", reason: "Void" }], "AlreadySettled");
  const voided = commit(t2.ledger, [{ op: "reverse", target: "inv", date: "2026-02-03", reason: "Void" }]).ledger;
  refused(voided, [{ op: "post", entry: posting(2) }], "MissingBasis");
});

test("original units must balance even when a rounding line hides the difference", () => {
  const { t0 } = workflow();
  const lines = [eur("ar", "D", "100.00", "110.00", "11", "10"), eur("sales", "C", "99.00", "108.90", "11", "10")];
  refused(t0, [entry("skew", "2026-01-16", ...lines, { ...usd("fx", "C", "1.10"), kind: "rounding" })], "Unbalanced");
  const split = [
    eur("ar", "D", "1.00", "1.02", "203", "200"),
    eur("sales", "C", "0.50", "0.51", "203", "200"),
    eur("sales", "C", "0.50", "0.51", "203", "200"),
  ];
  commit(t0, [entry("even", "2026-01-16", ...split)]);
});

test("realistic bad input is refused with a typed code", () => {
  const ledger = value(createLedger(usdBook()));
  const sale = (over: object = {}, first: object = {}) => {
    const good = entry("sale", "2026-01-05", usd("cash", "D", "8.00"), usd("sales", "C", "8.00")).entry;
    return [{ op: "post", entry: { ...good, ...over, lines: [{ ...good.lines[0], ...first }, good.lines[1]] } }];
  };
  for (const units of ["8", "8.0", "08.00", "-8.00", "+8.00", "1e2", "8,000.00", " 8.00", "0.00", "", 8, "10000000000000000.00"])
    refused(ledger, sale({}, { units }), "InvalidAmount");
  for (const date of ["2026-02-30", "2026-1-5", "2025-12-31", "2026-01-05T00:00:00Z"]) refused(ledger, sale({ date }), "InvalidDate");
  refused(ledger, sale({}, { account: "bank" }), "UnknownAccount");
  refused(ledger, sale({}, { currency: "EUR" }), "WrongCurrency");
  refused(ledger, sale({}, { booked: "8.01" }), "InvalidAmount");
  refused(ledger, sale({}, { rate: { n: "1", d: "1", source: "x", date: "2026-01-05" } }), "InvalidRate");
  refused(ledger, sale({ id: "reversal:x" }), "ReservedIdentity");
  refused(ledger, sale({ source: "" }), "InvalidEdit");
  refused(ledger, sale({ approvedBy: "agent:jo" }), "InvalidEdit");
  refused(ledger, [{ op: "reopen", period: "2026-01" }], "InvalidEdit");
  refused(ledger, [], "InvalidEdit");
  refused(ledger, [{ op: "reverse", target: "nope", date: "2026-01-05", reason: "x" }], "UnknownEntry");
  refused(ledger, [account("cash", "1001", "asset", "USD")], "DuplicateAccount");
  refused(ledger, [account("till", "1000", "asset", "USD")], "DuplicateAccount");
  refused(ledger, [account("till", "1001", "asset", "EUR")], "WrongCurrency");
  const posted = commit(ledger, sale() as Edit[]).ledger;
  refused(posted, sale({ source: "test:other" }), "DuplicateEntry");
  refused(posted, [{ op: "reverse", target: "sale", date: "2026-01-04", reason: "x" }], "InvalidDate");
  const eurBook = workflow().t0;
  refused(eurBook, [entry("r", "2026-01-16", eur("ar", "D", "1.00", "1.10", "22", "20"), eur("sales", "C", "1.00", "1.10", "22", "20"))], "InvalidRate");
  refused(eurBook, [entry("z", "2026-01-16", eur("ar", "D", "0.01", "0.00", "1", "10"), eur("sales", "C", "0.01", "0.00", "1", "10"))], "InvalidAmount");
  const broken = createLedger({ ...usdBook(), scales: { EUR: 2 } });
  assert.equal(broken.ok ? "" : broken.code, "InvalidBook");
});

test("one bad edit refuses the whole batch", () => {
  const ledger = value(createLedger(usdBook()));
  const good = entry("good", "2026-01-05", usd("cash", "D", "8.00"), usd("sales", "C", "8.00"));
  const bad = entry("bad", "2026-01-05", usd("cash", "D", "8.00"), usd("sales", "C", "7.99"));
  assert.equal(refused(ledger, [good, { op: "closePeriod", period: "2026-01" }, bad], "PeriodClosed").details?.edit, 3);
  assert.equal(refused(ledger, [good, bad], "Unbalanced").details?.edit, 2);
  assert.equal(ledger.records.length, 0);
});

test("a batch that posts and reverses has no undo, and a chart opened after a close keeps the old seal", () => {
  const ledger = value(createLedger(usdBook()));
  const sale = entry("sale", "2026-01-05", usd("cash", "D", "8.00"), usd("sales", "C", "8.00"));
  const both = commit(ledger, [sale, { op: "reverse", target: "sale", date: "2026-01-05", reason: "Oops" }]);
  assert.equal(both.change.previous, undefined);
  assert.equal(both.change.movements[0]!.after.booked, "0.00");
  const closed = commit(both.ledger, [{ op: "closePeriod", period: "2026-01" }], "manager:pat");
  const opened = commit(closed.ledger, [account("bank", "1010", "asset", "USD")]);
  assert.deepEqual(opened.change, { entries: [], accounts: ["bank"], movements: [], periods: {}, profitImpact: {} });
  const february = commit(opened.ledger, [{ op: "closePeriod", period: "2026-02" }], "manager:pat").ledger;
  assert.notEqual(february.closes[0]!.seal.chart, february.closes[1]!.seal.chart);
  assert.deepEqual(verifyIntegrity(february), { valid: true, checked: { records: 2, closes: 2 }, problems: [] });
});

test("tampering with stored books is found", () => {
  type Mutable = { -readonly [K in keyof Ledger]: any };
  const { t3 } = workflow();
  const tamper = (change: (ledger: Mutable) => void) => {
    const copy = structuredClone(t3.ledger) as Mutable;
    change(copy);
    const { valid, problems } = verifyIntegrity(copy);
    assert.equal(valid, false);
    assert.equal(restore(copy).ok, false);
    return problems[0]!;
  };
  assert.equal(tamper((l) => (l.records[1].entry.lines[0].units = l.records[1].entry.lines[0].booked = "112.01")).code, "Unbalanced");
  assert.equal(tamper((l) => (l.records[0].entry.lines[0].booked = "110.01")).code, "InvalidAmount");
  assert.deepEqual(
    tamper((l) => l.records[0].entry.lines.forEach((line: any) => Object.assign(line, { booked: "120.00", rate: { ...line.rate, n: "6", d: "5" } }))).details?.differs,
    ["statements"],
  );
  assert.deepEqual(tamper((l) => (l.book.accounts[1].path = "Assets:Bank")).details?.differs, ["chart"]);
  assert.deepEqual(tamper((l) => (l.closes[0].seal.statements = "0".repeat(64))).details?.differs, ["statements"]);
  const early = structuredClone(t3.ledger) as Mutable;
  early.closes[0].records = 0;
  assert.deepEqual(verifyIntegrity(early).problems.map(({ code }) => code), ["IntegrityFailure", "PeriodClosed"]);
  assert.equal(tamper((l) => (l.closes[0].records = 9)).code, "IntegrityFailure");
  assert.equal(tamper((l) => (l.records[1].entry.source = "billing:021")).code, "DuplicateSource");
  assert.equal(tamper((l) => l.records.shift()).code, "MissingBasis");
  assert.equal(tamper((l) => (l.records[1].replaces = "inv")).code, "IntegrityFailure");
  assert.equal(tamper((l) => delete l.closes).code, "IntegrityFailure");
  const undone = structuredClone(commit(t3.ledger, t3.change.previous!).ledger) as Mutable;
  undone.records[2].entry.lines[0].units = undone.records[2].entry.lines[0].booked = "111.00";
  undone.records[2].entry.lines[2].units = undone.records[2].entry.lines[2].booked = "1.00";
  assert.match(verifyIntegrity(undone).problems[0]!.message, /not the exact reversal/);
});

test("canonical text, hashing and ordering match UTF-8 and SHA-256", () => {
  const samples = ["", "abc", "é€😀\u2028\u0001\"\\", "x".repeat(55), "x".repeat(56), "x".repeat(64), "日本語".repeat(500)];
  for (const sample of samples) assert.equal(sha256(sample), createHash("sha256").update(sample, "utf8").digest("hex"));
  assert.equal(canonical({ b: [2, { d: null, c: "é" }], a: true }), '{"a":true,"b":[2,{"c":"é","d":null}]}');
  assert.equal(digest({ b: 1, a: 2 }), digest({ a: 2, b: 1 }));
  const words = ["é", "z", "😀", "\uffee", "a", "aa", "\ud7ff", "Z", "😁"];
  assert.deepEqual([...words].sort(compare), [...words].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))));
  refused(value(createLedger(usdBook())), [account("\ud800", "1", "asset", "USD")], "InvalidEdit");
});
