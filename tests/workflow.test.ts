import assert from "node:assert/strict";
import { test } from "node:test";
import { apply, preview, report, restore, revert, trace, trialTotals, verifyIntegrity } from "../src/index.ts";
import type { Edit, Line, Report, Seal } from "../src/index.ts";
import { commit, entry, load, posting, read, refused, steps, usd, value, workflow } from "./support.ts";

const january = load<Report>("january");
const february = load<Report>("february");
const rows = (path: string) => read(path).trim().split("\n").map((row) => row.split(","));

test("the invoice, close and receipt reproduce every locked change, statement and seal", () => {
  const { t1, t2, t3 } = workflow();
  assert.deepEqual([t1.change, t2.change, t3.change], steps.map((step) => step.change));
  for (const { ledger } of [t1, t2, t3]) assert.deepEqual(value(report(ledger, "2026-01")), january);
  assert.deepEqual(value(report(t3.ledger, "2026-02")), february);
  assert.deepEqual(t3.ledger.closes.map(({ seal }) => seal), [load<Seal>("seal")]);
  assert.deepEqual(value(trialTotals(t1.ledger, "2026-01")), ["0.00", "110.00", "110.00", "0.00"]);
  assert.deepEqual(value(trialTotals(t3.ledger, "2026-02")), ["0.00", "112.00", "112.00", "0.00"]);
  assert.equal(verifyIntegrity(t3.ledger).valid, true);
});

test("engine postings equal the independent oracle rows", () => {
  const { ledger } = workflow().t3;
  const paths = new Map(ledger.book.accounts.map((account) => [account.id, account.path]));
  const booked = ledger.records.flatMap(({ entry: { date, lines } }) =>
    lines.map((line) => [date, paths.get(line.account), "USD", (line.side === "C" ? "-" : "") + line.booked].join(",")),
  );
  assert.deepEqual(booked.sort(), rows("oracle/expected.csv").slice(1).map((row) => row.join(",")).sort());
});

test("rounding vectors book through real postings, and a wrong cent is refused", () => {
  const { t0 } = workflow();
  const open: Edit[] = (["asset", "income"] as const).map((type) => ({
    op: "openAccount",
    account: { id: `any-${type}`, code: `9-${type}`, path: `Any:${type}`, type, currencies: ["EUR", "JPY", "KWD"] },
  }));
  const vectors = rows("fixtures/rounding.csv").slice(1) as [string, string, string, string, string, string][];
  assert.equal(vectors.length, 6);
  for (const [currency, units, n, d, booked, reason] of vectors) {
    const lines = (["D", "C"] as const).map((side, i): Line => ({
      account: i ? "any-income" : "any-asset",
      side,
      currency,
      units,
      booked,
      rate: { n, d, source: "agreed", date: "2026-01-16" },
    }));
    commit(t0, [...open, entry(reason, "2026-01-16", ...lines)]);
    const cent = booked.replace(/.$/, (last) => String((Number(last) + 1) % 10));
    const wrong = refused(t0, [...open, entry(reason, "2026-01-16", ...lines.map((line) => ({ ...line, booked: cent })))], "InvalidAmount");
    assert.deepEqual([wrong.details?.edit, wrong.details?.line, wrong.details?.expected], [3, 1, booked]);
  }
});

test("a reused source is refused under a new ID, in the book, in one batch and after reversal", () => {
  const { t3 } = workflow();
  const again = { ...entry("other", "2026-02-07", usd("cash", "D", "1.00"), usd("fx", "C", "1.00")).entry, source: "bank:658" };
  refused(t3.ledger, [{ op: "post", entry: again }], "DuplicateSource");
  const undone = commit(t3.ledger, [{ op: "reverse", target: "pay", date: "2026-02-06", reason: "Void" }]).ledger;
  refused(undone, [{ op: "post", entry: again }], "DuplicateSource");
  const twins = ["a", "b"].map((id) => ({ op: "post", entry: { ...again, id, source: "bank:700" } }));
  assert.equal(refused(t3.ledger, twins, "DuplicateSource").details?.edit, 2);
});

test("a missing gain, missing carrying reference or extra precision is refused with its position", () => {
  const { ledger } = workflow().t2;
  const noGain = posting(2);
  noGain.lines.pop();
  assert.equal(refused(ledger, [{ op: "post", entry: noGain }], "Unbalanced").details?.difference, "2.00");
  const noBasis = posting(2);
  delete noBasis.lines[1]!.carrying;
  assert.equal(refused(ledger, [{ op: "post", entry: noBasis }], "MissingBasis").details?.line, 2);
  const precise = posting(2);
  precise.lines[0]!.units = "112.001";
  assert.equal(refused(ledger, [{ op: "post", entry: precise }], "InvalidAmount").details?.line, 1);
});

test("closed months refuse late invoices, stale undo and out-of-order closes", () => {
  const { t1, t2 } = workflow();
  refused(t1.ledger, [{ op: "closePeriod", period: "2026-02" }], "CloseOutOfOrder");
  refused(t2.ledger, [{ op: "closePeriod", period: "2026-01" }], "PeriodClosed");
  refused(t2.ledger, [{ op: "post", entry: { ...posting(0), id: "late", source: "billing:022" } }], "PeriodClosed");
  refused(t2.ledger, t1.change.previous!, "PeriodClosed");
});

test("undoing the receipt posts one exact reversal and reopens the receivable", () => {
  const { t3 } = workflow();
  const { ledger, change } = commit(t3.ledger, t3.change.previous!);
  assert.deepEqual(change.movements.map((row) => [row.account, row.after.units, row.after.booked]), [
    ["ar", "100.00", "110.00"],
    ["cash", "0.00", "0.00"],
    ["fx", "0.00", "0.00"],
  ]);
  assert.deepEqual(change.profitImpact, { "2026-02": "-2.00" });
  assert.equal(value(report(ledger, "2026-02")).profit, "0.00");
  assert.equal(refused(ledger, t3.change.previous!, "AlreadyReversed").details?.reversedBy, "reversal:pay");
  const paid = commit(ledger, [{ op: "post", entry: { ...posting(2), id: "pay2", source: "bank:659" } }]).ledger;
  refused(paid, change.previous!, "AlreadySettled");
  const redone = commit(ledger, change.previous!).ledger;
  assert.deepEqual(value(report(redone, "2026-02")).assets, february.assets);
});

test("reverting across a close fails whole, and an open-month revert is one legal batch", () => {
  const { t1, t2, t3 } = workflow();
  const across = revert(t3.ledger, t1.ledger);
  assert.equal(across.ok ? "" : across.code, "PeriodClosed");
  const back = commit(t3.ledger, value(revert(t3.ledger, t2.ledger)));
  assert.deepEqual(back.change.entries, ["reversal:pay"]);
  assert.deepEqual(value(revert(t3.ledger, t3.ledger)), []);
  const unrelated = revert(t1.ledger, t3.ledger);
  assert.equal(unrelated.ok ? "" : unrelated.code, "UnrelatedLedger");
});

test("apply commits only what was previewed against the same ledger", () => {
  const { t1, t2 } = workflow();
  const edits = [{ op: "post" as const, entry: posting(2) }];
  const { proposal } = value(preview(t1.ledger, edits));
  const code = (ledger = t1.ledger, sent: readonly Edit[] = edits) => {
    const outcome = apply(ledger, sent, { actor: "editor:ann", proposal });
    return outcome.ok ? "applied" : outcome.code;
  };
  assert.equal(code(), "applied");
  assert.equal(code(t2.ledger), "ProposalMismatch");
  assert.equal(code(t1.ledger, [{ op: "post", entry: { ...posting(2), memo: "Changed" } }]), "ProposalMismatch");
});

test("preview resolves account codes to stable IDs", () => {
  const { t0 } = workflow();
  const { lines, ...rest } = posting(0);
  const codes: Record<string, string> = { ar: "1100", sales: "4000" };
  const coded = lines.map(({ account, ...line }) => ({ ...line, accountCode: codes[account]! }));
  const reviewed = value(preview(t0, [{ op: "post", entry: { ...rest, lines: coded } }]));
  assert.deepEqual(reviewed.edits, [steps[0]!.edit]);
  coded[1]!.accountCode = "4001";
  assert.equal(refused(t0, [{ op: "post", entry: { ...rest, lines: coded } }], "UnknownAccount").details?.line, 2);
  const unresolved = apply(t0, [{ op: "post", entry: { ...rest, lines: coded } }] as unknown as Edit[], { actor: "a", proposal: "" });
  assert.equal(unresolved.ok ? "" : unresolved.code, "InvalidEdit");
});

test("trace ties the cleared receivable to its invoice, receipt and seal", () => {
  const { ledger } = workflow().t3;
  const found = value(trace(ledger, { account: "ar", currency: "EUR", period: "2026-02" }));
  assert.deepEqual(found.row, february.trial[0]);
  assert.deepEqual(found.lines.map(({ entry: id, line, column, source }) => [id, line, column, source]), [
    ["inv", 1, "opening", "billing:021"],
    ["pay", 2, "movement", "bank:658"],
  ]);
  assert.equal(found.seal, null);
  assert.deepEqual(value(trace(ledger, { account: "ar", currency: "EUR", period: "2026-01" })).seal, load("seal"));
});

test("a stored ledger restores to identical bytes, frozen", () => {
  const { ledger } = workflow().t3;
  const stored = JSON.stringify(ledger);
  const restored = value(restore(JSON.parse(stored)));
  assert.equal(JSON.stringify(restored), stored);
  assert.throws(() => ((restored.records[0]!.entry.lines[0] as { booked: string }).booked = "1.00"), TypeError);
});
