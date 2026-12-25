import { createLedger } from "../src/index.ts";
import type { Applied, Book, DraftEdit, Edit, Ledger, Line } from "../src/index.ts";
import { commit, usd, value } from "./support.ts";

export const SEEDS = [1, 7, 42, 658, 2026, 31337];

const FOREIGN = { EUR: [2, 11, 10], JPY: [0, 1, 150], KWD: [3, 13, 4] } as const;
type Foreign = keyof typeof FOREIGN;

export const seededBook: Book = {
  id: "seeded",
  functional: "USD",
  scales: { USD: 2, EUR: 2, JPY: 0, KWD: 3 },
  fiscalStartMonth: 4,
  firstPeriod: "2026-01",
  timeZone: "America/Chicago",
  accounts: (
    [
      ["cash", "1000", "Assets:Cash", "asset", ["USD"]],
      ["ar", "1100", "Assets:Receivable", "asset", ["EUR", "JPY", "KWD", "USD"]],
      ["ap", "2100", "Liabilities:Payable", "liability", ["EUR", "JPY", "KWD", "USD"]],
      ["capital", "3000", "Equity:Capital", "equity", ["USD"]],
      ["sales", "4000", "Income:Sales", "income", ["EUR", "JPY", "KWD", "USD"]],
      ["fx", "4900", "Income:FxGain", "income", ["USD"]],
      ["costs", "5000", "Expenses:Costs", "expense", ["EUR", "JPY", "KWD", "USD"]],
      ["travel", "5100", "Expenses:Travel", "expense", ["USD"]],
    ] as const
  ).map(([id, code, path, type, currencies]) => ({ id, code, path, type, currencies })),
};

const text = (value: bigint, scale: number) => {
  const whole = value / 10n ** BigInt(scale);
  return scale ? `${whole}.${String(value % 10n ** BigInt(scale)).padStart(scale, "0")}` : `${whole}`;
};

/** Six months of sales, refunds, foreign bills and settlements, corrections, voids and closes. */
export function* seeded(seed: number): Generator<{ before: Ledger; edits: readonly DraftEdit[]; applied: Applied }> {
  let state = seed;
  const below = (limit: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
  };
  const cents = () => BigInt(1 + below(500_000));
  let ledger = value(createLedger(seededBook));
  let serial = 0;
  const open: { entry: string; line: Line }[] = [];
  const plain: string[] = [];
  const make = (date: string, memo: string, lines: Line[], replacing = false) => {
    const id = `e${++serial}`;
    return { id, source: replacing ? `fix:${serial}` : `bank:${serial}`, date, memo, lines };
  };
  const swap = (side: "D" | "C") => (side === "D" ? "C" : "D");

  for (let month = 1; month <= 6; month++) {
    const period = `2026-0${month}`;
    for (let day = 1; day <= 24; day += 2) {
      const date = `${period}-${String(day).padStart(2, "0")}`;
      const batch: Edit[] = [];
      const pick = below(10);
      const amount = text(cents(), 2);
      if (month === 1 && day === 1) {
        batch.push({ op: "post", entry: make(date, "Capital", [usd("cash", "D", "9000.00"), usd("capital", "C", "9000.00")]) });
      } else if (pick < 3) {
        const refund = pick === 0;
        const entry = make(date, refund ? "Refund" : "Sale", [
          usd("cash", refund ? "C" : "D", amount),
          usd("sales", refund ? "D" : "C", amount),
        ]);
        plain.push(entry.id);
        batch.push({ op: "post", entry });
      } else if (pick < 6) {
        const currency = (["EUR", "JPY", "KWD"] as const)[below(3)]! as Foreign;
        const [scale, n, d] = FOREIGN[currency];
        const units = 1n + BigInt(below(900_000)) + (currency === "JPY" ? 100n : 1n);
        const top = units * BigInt(n) * 100n;
        const bottom = BigInt(d) * 10n ** BigInt(scale);
        let booked = (2n * top + bottom) / (2n * bottom);
        if ((2n * top + bottom) % (2n * bottom) === 0n && booked % 2n === 1n) booked -= 1n;
        const line = (account: string, side: "D" | "C"): Line => ({
          account,
          side,
          currency,
          units: text(units, scale),
          booked: text(booked, 2),
          rate: { n: String(n), d: String(d), source: "agreed", date },
        });
        const invoice = below(2) === 0;
        const entry = make(date, invoice ? "Invoice" : "Bill", invoice
          ? [line("ar", "D"), line("sales", "C")]
          : [line("costs", "D"), line("ap", "C")]);
        open.push({ entry: entry.id, line: entry.lines[invoice ? 0 : 1]! });
        batch.push({ op: "post", entry });
      } else if (pick < 8 && open.length) {
        const [{ entry: carried, line }] = open.splice(below(open.length), 1) as [(typeof open)[number]];
        const booked = BigInt(line.booked.replace(".", ""));
        const paid = booked + BigInt(below(400)) + 1n;
        const release: Line = { ...line, side: swap(line.side), carrying: { entry: carried, line: line.side === "D" ? 1 : 2 } };
        batch.push({
          op: "post",
          entry: make(date, "Settlement", [
            usd("cash", line.side, text(paid, 2)),
            release,
            { ...usd("fx", swap(line.side), text(paid - booked, 2)), kind: "realizedFx" },
          ]),
        });
      } else if (pick === 8 && plain.length) {
        const [target] = plain.splice(below(plain.length), 1) as [string];
        const undo: Edit = { op: "reverse", target, date, reason: "Entered twice" };
        batch.push(
          below(2)
            ? undo
            : { op: "correct", reverse: undo, replacement: make(date, "Corrected", [usd("cash", "D", amount), usd("sales", "C", amount)], true) },
        );
      } else {
        const half = text(cents(), 2);
        const total = text(BigInt(amount.replace(".", "")) + BigInt(half.replace(".", "")), 2);
        batch.push({
          op: "post",
          entry: make(date, "Split expense", [usd("travel", "D", amount), usd("costs", "D", half), usd("cash", "C", total)]),
        });
      }
      const applied = commit(ledger, batch);
      yield { before: ledger, edits: batch, applied };
      ledger = applied.ledger;
    }
    if (month > 1) {
      const edits: Edit[] = [{ op: "closePeriod", period: `2026-0${month - 1}` }];
      const applied = commit(ledger, edits, "manager:pat");
      yield { before: ledger, edits, applied };
      ledger = applied.ledger;
    }
  }
}
