import { compare } from "./canonical.ts";
import { fiscalYearStart, periodOf } from "./dates.ts";
import { format, minor } from "./money.ts";
import type { AccountType, Ledger, Line, Report, Totals, TrialRow } from "./types.ts";

type Sums = [opening: bigint, debits: bigint, credits: bigint];
type Row = { account: string; currency: string; units: Sums; booked: Sums };

/** Debit-positive minor units. */
export const signed = (line: Line, field: "units" | "booked"): bigint =>
  line.side === "D" ? minor(line[field]) : -minor(line[field]);

const closing = ([opening, debits, credits]: Sums) => opening + debits - credits;
const totals = (sums: Sums, scale: number): Totals => [
  format(sums[0], scale),
  format(sums[1], scale),
  format(sums[2], scale),
  format(closing(sums), scale),
];

export const byAccount = (a: { account: string; currency: string }, b: { account: string; currency: string }) =>
  compare(a.account, b.account) || compare(a.currency, b.currency);

function trialRows(ledger: Ledger, period: string): Row[] {
  const rows = new Map<string, Row>();
  for (const { entry } of ledger.records) {
    const month = periodOf(entry.date);
    if (month > period) continue;
    for (const line of entry.lines) {
      const key = `${line.currency}${line.account}`;
      let row = rows.get(key);
      if (!row) {
        row = { account: line.account, currency: line.currency, units: [0n, 0n, 0n], booked: [0n, 0n, 0n] };
        rows.set(key, row);
      }
      for (const field of ["units", "booked"] as const) {
        if (month < period) row[field][0] += signed(line, field);
        else row[field][line.side === "D" ? 1 : 2] += minor(line[field]);
      }
    }
  }
  return [...rows.values()]
    .filter((row) => [...row.units, ...row.booked].some((value) => value !== 0n))
    .sort(byAccount);
}

/** Functional totals of every trial row: opening, debit movement, credit movement, closing. */
export function buildTrialTotals(ledger: Ledger, period: string): Totals {
  const sums: Sums = [0n, 0n, 0n];
  for (const row of trialRows(ledger, period)) row.booked.forEach((value, i) => (sums[i as 0 | 1 | 2] += value));
  return totals(sums, ledger.book.scales[ledger.book.functional]!);
}

export function buildReport(ledger: Ledger, period: string): Report {
  const { book } = ledger;
  const scale = book.scales[book.functional]!;
  const types = new Map(book.accounts.map((account) => [account.id, account.type]));
  const yearStart = fiscalYearStart(period, book.fiscalStartMonth);
  const cumulative: Record<AccountType, bigint> = { asset: 0n, liability: 0n, equity: 0n, income: 0n, expense: 0n };
  let income = 0n;
  let expense = 0n;
  let priorEarnings = 0n;
  let yearProfit = 0n;
  for (const { entry } of ledger.records) {
    const month = periodOf(entry.date);
    if (month > period) continue;
    for (const line of entry.lines) {
      const type = types.get(line.account)!;
      const value = signed(line, "booked");
      cumulative[type] += value;
      if (type !== "income" && type !== "expense") continue;
      if (month < yearStart) priorEarnings -= value;
      else yearProfit -= value;
      if (month !== period) continue;
      if (type === "income") income -= value;
      else expense += value;
    }
  }
  const capital = -cumulative.equity;
  const money = (value: bigint) => format(value, scale);
  return {
    period,
    trial: trialRows(ledger, period).map(
      (row): TrialRow => ({
        account: row.account,
        currency: row.currency,
        units: totals(row.units, book.scales[row.currency]!),
        booked: totals(row.booked, scale),
      }),
    ),
    income: money(income),
    expense: money(expense),
    profit: money(income - expense),
    assets: money(cumulative.asset),
    liabilities: money(-cumulative.liability),
    capital: money(capital),
    priorEarnings: money(priorEarnings),
    yearProfit: money(yearProfit),
    equity: money(capital + priorEarnings + yearProfit),
  };
}
