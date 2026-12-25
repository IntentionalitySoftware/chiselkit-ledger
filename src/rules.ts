import { canonical, digest } from "./canonical.ts";
import { lastDay, nextPeriod, periodOf } from "./dates.ts";
import { convert, format, MAX_MINOR, parseAmount } from "./money.ts";
import { located, Refusal } from "./outcome.ts";
import { buildReport } from "./report.ts";
import type { Account, Book, Close, Edit, Entry, Ledger, Line, Posted, Rate, Reverse, Seal } from "./types.ts";

export const POLICY = "ledger-v1";
export const REPORT_VERSION = "monthly-v1";
/** The locked `reverse` edit carries no ID or source, so both derive from the target under this prefix. */
export const REVERSAL = "reversal:";

/** A mutable copy of a ledger with lookup tables, discarded whole when any edit is refused. */
export type Draft = {
  book: Omit<Book, "accounts"> & { accounts: Account[] };
  records: Posted[];
  closes: Close[];
  accounts: Map<string, Account>;
  codes: Map<string, string>;
  byId: Map<string, Posted>;
  sources: Set<string>;
  reversedBy: Map<string, string>;
  /** Reversals form a chain; every link points to the original entry it switches off or on. */
  root: Map<string, string>;
  inactive: Set<string>;
  /** Original entry ID → line position → the active entry that settles it. */
  settledBy: Map<string, Map<number, string>>;
};

export function draft(book: Book): Draft {
  const empty: Draft = {
    book: { ...book, accounts: [] },
    records: [],
    closes: [],
    accounts: new Map(),
    codes: new Map(),
    byId: new Map(),
    sources: new Set(),
    reversedBy: new Map(),
    root: new Map(),
    inactive: new Set(),
    settledBy: new Map(),
  };
  for (const account of book.accounts) openAccount(empty, account);
  return empty;
}

/** Rebuilds the lookup tables of a ledger whose records already passed the rules. */
export function index(ledger: Ledger): Draft {
  const to = draft(ledger.book);
  to.closes = [...ledger.closes];
  for (const record of ledger.records) append(to, record);
  return to;
}

export function openAccount(to: Draft, account: Account): void {
  const duplicate = to.accounts.has(account.id) ? "id" : to.codes.has(account.code) ? "code" : undefined;
  if (duplicate)
    throw new Refusal("DuplicateAccount", `Account ${duplicate} "${account[duplicate]}" is already in use`, {
      remedy: `Use the existing account or choose another ${duplicate}`,
    });
  const unknown = account.currencies.find((currency) => !Object.hasOwn(to.book.scales, currency));
  if (unknown)
    throw new Refusal("WrongCurrency", `Account "${account.id}" uses ${unknown}, which the book does not define`, {
      remedy: `Use one of ${Object.keys(to.book.scales).sort().join(", ")}`,
    });
  to.accounts.set(account.id, account);
  to.codes.set(account.code, account.id);
  to.book.accounts.push(account);
}

export const nextToClose = (to: { book: Book; closes: readonly Close[] }): string =>
  to.closes.length ? nextPeriod(to.closes.at(-1)!.seal.period) : to.book.firstPeriod;

function requireOpen(to: Draft, date: string): void {
  if (date < `${to.book.firstPeriod}-01`)
    throw new Refusal("InvalidDate", `${date} is before the book's first period ${to.book.firstPeriod}`, {
      remedy: "Post opening balances in the first period",
    });
  if (periodOf(date) < nextToClose(to))
    throw new Refusal("PeriodClosed", `${date} falls in ${periodOf(date)}, which is closed`, {
      period: periodOf(date),
      remedy: `Review an adjustment dated ${nextToClose(to)}-01 or later`,
    });
}

function gcd(a: bigint, b: bigint): bigint {
  while (b) [a, b] = [b, a % b];
  return a;
}

function requireBooked(book: Book, line: Line, rate: Rate, units: bigint, booked: bigint): void {
  const factor = gcd(BigInt(rate.n), BigInt(rate.d));
  if (factor !== 1n)
    throw new Refusal("InvalidRate", `Rate ${rate.n}/${rate.d} is not reduced`, {
      remedy: `Use ${BigInt(rate.n) / factor}/${BigInt(rate.d) / factor}`,
    });
  const scale = book.scales[book.functional]!;
  const expected = convert(units, rate, book.scales[line.currency]!, scale);
  if (expected === 0n || expected > MAX_MINOR)
    throw new Refusal("InvalidAmount", `${line.units} ${line.currency} at ${rate.n}/${rate.d} is outside the posting range`, {
      remedy: "Check the rate direction: functional units per one original unit",
    });
  if (expected !== booked)
    throw new Refusal(
      "InvalidAmount",
      `${line.units} ${line.currency} at ${rate.n}/${rate.d} books ${format(expected, scale)} ${book.functional}, not ${line.booked}`,
      { expected: format(expected, scale), remedy: "Book the rounded result of the reviewed rate" },
    );
}

function checkLine(to: Draft, line: Line): { units: bigint; booked: bigint; releases: boolean } {
  const { book } = to;
  const account = to.accounts.get(line.account);
  if (!account)
    throw new Refusal("UnknownAccount", `Account "${line.account}" is not in the chart`, {
      remedy: "Open the account first or use an existing account ID",
    });
  if (!account.currencies.includes(line.currency))
    throw new Refusal("WrongCurrency", `Account "${account.id}" does not accept ${line.currency}`, {
      remedy: `Use ${account.currencies.join(" or ")}, or another account`,
    });
  const units = parseAmount(line.units, book.scales[line.currency]!, "units", line.currency);
  const booked = parseAmount(line.booked, book.scales[book.functional]!, "booked", book.functional);
  if (line.currency === book.functional) {
    if (line.rate || line.carrying)
      throw new Refusal("InvalidRate", `A ${book.functional} line has no rate or carrying reference`, {
        remedy: "Remove rate and carrying",
      });
    if (units !== booked)
      throw new Refusal("InvalidAmount", `A ${book.functional} line must book its own units`, { expected: line.units });
    return { units, booked, releases: false };
  }
  if (!line.rate)
    throw new Refusal("MissingBasis", `The ${line.currency} line has no rate`, {
      remedy: "Add the reviewed rate, its source and its date",
    });
  if (line.kind)
    throw new Refusal("InvalidEdit", `A ${line.kind} line must be in ${book.functional}`, {
      remedy: `Book the difference as its own ${book.functional} line`,
    });
  requireBooked(book, line, line.rate, units, booked);
  const releases = (account.type === "asset" && line.side === "C") || (account.type === "liability" && line.side === "D");
  return { units, booked, releases };
}

/** Why a line cannot be released at its carrying value: no partial allocation and no new price. */
function mismatch(to: Draft, line: Line, basis: Line, releases: boolean): string | undefined {
  if (!releases) return "only a credit to an asset or a debit to a liability releases a balance";
  if (basis.account !== line.account || basis.currency !== line.currency || basis.side === line.side)
    return "it is not the opposite side of the same account and currency";
  if (basis.units !== line.units) return `it holds ${basis.units} ${basis.currency} and must be settled in full`;
  if (basis.booked !== line.booked || canonical(basis.rate) !== canonical(line.rate))
    return `it carries ${basis.booked} ${to.book.functional} at its own rate, source and date`;
  return undefined;
}

function requireCarrying(to: Draft, line: Line, releases: boolean, date: string): void {
  const { entry: id, line: position } = line.carrying!;
  const target = to.byId.get(id);
  const basis = target?.entry.lines[position - 1];
  if (!target || target.reverses !== undefined || !basis)
    throw new Refusal("MissingBasis", `No original line ${position} of entry "${id}" to carry`, {
      remedy: "Reference the entry and one-based line that first booked the balance",
    });
  const wrong = mismatch(to, line, basis, releases);
  if (wrong)
    throw new Refusal("BasisMismatch", `Line ${position} of "${id}" cannot be released here: ${wrong}`, {
      remedy: "Copy units, booked and rate from the carried line; show any difference as a realizedFx line",
    });
  if (date < target.entry.date)
    throw new Refusal("InvalidDate", `A settlement cannot precede "${id}", dated ${target.entry.date}`, {
      remedy: "Check the settlement date",
    });
}

function requireBalanced(to: Draft, entry: Entry): void {
  const { functional, scales } = to.book;
  const checked = entry.lines.map((line, i) => ({ line, ...located({ line: i + 1 }, () => checkLine(to, line)) }));
  const mixed = new Set(entry.lines.map((line) => line.currency)).size > 1;
  checked.forEach(({ line, releases }, i) =>
    located({ line: i + 1 }, () => {
      if (line.carrying) requireCarrying(to, line, releases, entry.date);
      else if (mixed && releases)
        throw new Refusal("MissingBasis", `The line releases ${line.currency} without naming the line it settles`, {
          remedy: "Add carrying with the original entry ID and one-based line",
        });
    }),
  );
  const booked = checked.reduce((sum, { line, booked: value }) => (line.side === "D" ? sum + value : sum - value), 0n);
  if (booked !== 0n)
    throw new Refusal(
      "Unbalanced",
      `Entry "${entry.id}" debits minus credits is ${format(booked, scales[functional]!)} ${functional}`,
      { difference: format(booked, scales[functional]!), remedy: "Correct the lines; the engine never adds a balancing line" },
    );
  const originals = checked.filter(({ line }) => !line.kind);
  const currency = originals[0]?.line.currency;
  if (!currency || currency === functional || originals.some(({ line }) => line.currency !== currency)) return;
  const units = originals.reduce((sum, { line, units: value }) => (line.side === "D" ? sum + value : sum - value), 0n);
  if (units !== 0n)
    throw new Refusal("Unbalanced", `Entry "${entry.id}" original ${currency} debits and credits differ`, {
      difference: format(units, scales[currency]!),
      remedy: `Balance the ${currency} units as well as ${functional}`,
    });
}

/** Marks an original entry active and claims every line it settles, or the reverse. */
function toggle(to: Draft, entry: Entry): void {
  const settlers = to.settledBy.get(entry.id);
  const claims = entry.lines.flatMap((line) => (line.carrying ? [line.carrying] : []));
  if (to.root.has(entry.id) && !to.inactive.has(entry.id)) {
    const settler = settlers && [...settlers.values()][0];
    if (settler)
      throw new Refusal("AlreadySettled", `Entry "${entry.id}" is settled by "${settler}"`, {
        settledBy: settler,
        remedy: `Reverse "${settler}" first`,
      });
    for (const { entry: id, line } of claims) to.settledBy.get(id)!.delete(line);
    to.inactive.add(entry.id);
    return;
  }
  for (const { entry: id, line } of claims) {
    if (to.inactive.has(id))
      throw new Refusal("MissingBasis", `Entry "${id}" was reversed, so nothing remains to settle`, {
        remedy: "Carry a line of an entry that still stands",
      });
    const settled = to.settledBy.get(id) ?? new Map<number, string>();
    if (settled.has(line))
      throw new Refusal("AlreadySettled", `Line ${line} of "${id}" is already settled by "${settled.get(line)}"`, {
        settledBy: settled.get(line),
        remedy: "Check for a duplicate receipt or carry another line",
      });
    to.settledBy.set(id, settled.set(line, entry.id));
  }
  to.inactive.delete(entry.id);
}

function append(to: Draft, record: Posted): void {
  const { entry, reverses } = record;
  const root = reverses === undefined ? entry.id : to.root.get(reverses)!;
  toggle(to, reverses === undefined ? entry : to.byId.get(root)!.entry);
  to.root.set(entry.id, root);
  if (reverses !== undefined) to.reversedBy.set(reverses, entry.id);
  to.byId.set(entry.id, record);
  to.sources.add(entry.source);
  to.records.push(record);
}

export function post(to: Draft, entry: Entry, replaces?: string): void {
  if (entry.id.startsWith(REVERSAL) || entry.source.startsWith(REVERSAL))
    throw new Refusal("ReservedIdentity", `IDs and sources starting "${REVERSAL}" belong to reversals`, {
      remedy: "Choose another ID or source, or use a reverse edit",
    });
  if (to.byId.has(entry.id))
    throw new Refusal("DuplicateEntry", `Entry ID "${entry.id}" is already in the book`, {
      remedy: "Use a new entry ID",
    });
  if (to.sources.has(entry.source))
    throw new Refusal("DuplicateSource", `Source "${entry.source}" is already booked`, {
      remedy: "Skip the duplicate, or correct the original with a new source revision",
    });
  requireOpen(to, entry.date);
  requireBalanced(to, entry);
  append(to, { entry, ...(replaces === undefined ? {} : { replaces }) });
}

function reversalOf(target: Entry, edit: Reverse): Entry {
  return {
    id: REVERSAL + target.id,
    source: REVERSAL + target.id,
    date: edit.date,
    memo: edit.reason,
    lines: target.lines.map((line) => ({ ...line, side: line.side === "D" ? "C" : "D" })),
  };
}

export function reverse(to: Draft, edit: Reverse): void {
  const target = to.byId.get(edit.target)?.entry;
  if (!target)
    throw new Refusal("UnknownEntry", `Entry "${edit.target}" is not in the book`, {
      remedy: "Use the ID of a posted entry",
    });
  const by = to.reversedBy.get(edit.target);
  if (by)
    throw new Refusal("AlreadyReversed", `Entry "${edit.target}" was reversed by "${by}"`, {
      reversedBy: by,
      remedy: "An entry is reversed once; post a new entry instead",
    });
  requireOpen(to, edit.date);
  if (edit.date < target.date)
    throw new Refusal("InvalidDate", `A reversal cannot precede its entry, dated ${target.date}`, {
      remedy: `Use ${target.date} or a later open date`,
    });
  append(to, { entry: reversalOf(target, edit), reverses: edit.target });
}

export const sealOf = (chart: Book, ledger: Ledger, period: string, actor: string): Seal => ({
  period,
  cutoff: lastDay(period),
  actor,
  policy: POLICY,
  reportVersion: REPORT_VERSION,
  chart: digest(chart),
  statements: digest(buildReport(ledger, period)),
});

export function requireNext(to: Draft, period: string): void {
  const next = nextToClose(to);
  if (period === next) return;
  throw period < next && period >= to.book.firstPeriod
    ? new Refusal("PeriodClosed", `${period} is already closed`, { period, remedy: "Closing is final" })
    : new Refusal("CloseOutOfOrder", `${period} cannot close: the next month to close is ${next}`, {
        next,
        remedy: `Close ${next} first`,
      });
}

export function closePeriod(to: Draft, period: string, actor: string): void {
  requireNext(to, period);
  to.closes.push({
    seal: sealOf(to.book, to, period, actor),
    accounts: to.accounts.size,
    records: to.records.length,
  });
}

export function applyEdit(to: Draft, edit: Edit, actor: string): void {
  switch (edit.op) {
    case "openAccount":
      return openAccount(to, edit.account);
    case "post":
      return post(to, edit.entry);
    case "reverse":
      return reverse(to, edit);
    case "correct":
      reverse(to, edit.reverse);
      return post(to, edit.replacement, edit.reverse.target);
    case "closePeriod":
      return closePeriod(to, edit.period, actor);
  }
}
