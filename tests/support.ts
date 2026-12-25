import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { apply, createLedger, digest, preview } from "../src/index.ts";
import type { Applied, Book, Change, Code, DraftEdit, Edit, Failure, Ledger, Line, Outcome } from "../src/index.ts";

export const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
export const load = <T>(name: string): T => JSON.parse(read(`fixtures/${name}.json`)) as T;
export type Step = { label: string; actor: string; edit: Edit; change: Change };

export function value<T>(outcome: Outcome<T>): T {
  assert.ok(outcome.ok, outcome.ok ? "" : `${outcome.code}: ${outcome.message}`);
  return outcome.value;
}

export function commit(ledger: Ledger, edits: readonly DraftEdit[], actor = "editor:ann", undoReason?: string): Applied {
  const options = undoReason === undefined ? {} : { undoReason };
  const reviewed = value(preview(ledger, edits, options));
  const applied = value(apply(ledger, reviewed.edits, { actor, proposal: reviewed.proposal, ...options }));
  assert.deepEqual(applied.change, reviewed.change);
  assert.deepEqual(applied.ledger.records.slice(ledger.records.length), reviewed.records);
  return applied;
}

/** The batch must be refused with `code` and leave the ledger untouched. */
export function refused(ledger: Ledger, edits: readonly unknown[], code: Code): Failure {
  const before = digest(ledger);
  const outcome = preview(ledger, edits as DraftEdit[]);
  assert.equal(outcome.ok ? "accepted" : outcome.code, code, outcome.ok ? "" : outcome.message);
  assert.equal(digest(ledger), before);
  return outcome as Failure;
}

export const book = load<Book>("book");
export const steps = load<Step[]>("workflow");
const [invoice, close, receipt] = steps as [Step, Step, Step];
const undo = (step: Step) => step.change.previous?.[0]?.op === "reverse" ? step.change.previous[0].reason : undefined;

export function workflow() {
  const t0 = value(createLedger(book));
  const t1 = commit(t0, [invoice.edit], invoice.actor, undo(invoice));
  const t2 = commit(t1.ledger, [close.edit], close.actor);
  const t3 = commit(t2.ledger, [receipt.edit], receipt.actor, undo(receipt));
  return { t0, t1, t2, t3 };
}

export const posting = (step: number) => structuredClone((steps[step]!.edit as Extract<Edit, { op: "post" }>).entry) as {
  -readonly [K in "id" | "source" | "date" | "memo"]: string;
} & { lines: { -readonly [K in keyof Line]: Line[K] }[] };

export const usd = (account: string, side: "D" | "C", units: string): Line => ({
  account,
  side,
  currency: "USD",
  units,
  booked: units,
});

export const entry = (id: string, date: string, ...lines: Line[]): Extract<Edit, { op: "post" }> => ({
  op: "post",
  entry: { id, source: `test:${id}`, date, memo: id, lines },
});

export const usdBook = (over: Partial<Book> = {}): Book => ({
  id: "shop",
  functional: "USD",
  scales: { USD: 2 },
  fiscalStartMonth: 1,
  firstPeriod: "2026-01",
  timeZone: "America/Chicago",
  accounts: (
    [
      ["capital", "3000", "equity"],
      ["cash", "1000", "asset"],
      ["loan", "2000", "liability"],
      ["sales", "4000", "income"],
      ["supplies", "5100", "expense"],
      ["travel", "5000", "expense"],
    ] as const
  ).map(([id, code, type]) => ({ id, code, path: `${type}:${id}`, type, currencies: ["USD"] })),
  ...over,
});
