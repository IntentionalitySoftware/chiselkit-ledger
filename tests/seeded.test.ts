import assert from "node:assert/strict";
import { test } from "node:test";
import { canonical, createLedger, report, restore, revert, trialTotals } from "../src/index.ts";
import type { Report } from "../src/index.ts";
import { commit, value } from "./support.ts";
import { seeded, seededBook, SEEDS } from "./seeded.ts";

const cents = (text: string) => BigInt(text.replace(".", ""));
const balances = (from: Report) =>
  from.trial.map((row) => [row.account, row.currency, row.units[3], row.booked[3]]).filter(([, , , booked]) => cents(booked!) !== 0n);

for (const seed of SEEDS)
  test(`seed ${seed}: identities hold after every step, closed months stay fixed, undo and replay are exact`, () => {
    const start = value(createLedger(seededBook));
    const sealed = new Map<string, string>();
    const batches = [];
    let ledger = start;
    for (const { before, edits, applied } of seeded(seed)) {
      ledger = applied.ledger;
      batches.push(edits);
      for (const { seal } of ledger.closes) {
        const text = canonical(value(report(ledger, seal.period)));
        assert.equal(sealed.get(seal.period) ?? text, text);
        sealed.set(seal.period, text);
      }
      for (const period of [...Object.keys(applied.change.periods), "2026-12"]) {
        const now = value(report(ledger, period));
        assert.equal(cents(now.assets), cents(now.liabilities) + cents(now.equity));
        assert.equal(cents(now.equity), cents(now.capital) + cents(now.priorEarnings) + cents(now.yearProfit));
        const [opening, debits, credits, closing] = value(trialTotals(ledger, period));
        assert.deepEqual([opening, closing, debits], ["0.00", "0.00", credits]);
      }
      if (applied.change.previous) {
        const undone = commit(ledger, value(revert(ledger, before))).ledger;
        assert.deepEqual(balances(value(report(undone, "2026-12"))), balances(value(report(before, "2026-12"))));
      }
    }
    assert.equal(ledger.closes.length, 5);
    assert.deepEqual(value(restore(JSON.parse(JSON.stringify(ledger)))), ledger);
    const replayed = batches.reduce((from, edits) => commit(from, edits, "manager:pat").ledger, start);
    assert.equal(canonical(replayed), canonical(ledger));
  });
