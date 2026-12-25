import { canonical, compare, digest } from "./canonical.ts";
import { periodOf } from "./dates.ts";
import { format } from "./money.ts";
import { attempt, freeze, located, Refusal } from "./outcome.ts";
import { buildReport, buildTrialTotals, byAccount, signed } from "./report.ts";
import { applyEdit, draft, index, nextToClose, POLICY, post, REPORT_VERSION, requireNext, reverse, sealOf } from "./rules.ts";
import type { Draft } from "./rules.ts";
import { parseBook, parseEdit, parseLedger, period as parsePeriod } from "./shape.ts";
import type {
  Book,
  Change,
  Close,
  Code,
  DraftEdit,
  Edit,
  Failure,
  Ledger,
  Line,
  Outcome,
  Posted,
  Report,
  Totals,
  TrialRow,
} from "./types.ts";

export type Options = {
  /** Reason text for the reversals proposed in `change.previous`. Defaults to "Undo <memo or ID>". */
  readonly undoReason?: string;
};
export type Preview = {
  /** The same edits with every account code replaced by its stable ID. Submit these to `apply`. */
  readonly edits: readonly Edit[];
  /** The exact records `apply` would append, including derived reversals and their IDs. */
  readonly records: readonly Posted[];
  readonly change: Change;
  /** Digest of the ledger this preview was computed against. */
  readonly base: string;
  /** Digest binding the book, base, ordered edits, policy and report version. */
  readonly proposal: string;
};
export type Review = Options & {
  /** The confirming actor, already authorized by the host. Recorded in the seal of a close. */
  readonly actor: string;
  readonly proposal: string;
};
export type Applied = { readonly ledger: Ledger; readonly change: Change };
export type Integrity = {
  readonly valid: boolean;
  /** Replay stops at the first bad record, so these counts show how far it got. */
  readonly checked: { readonly records: number; readonly closes: number };
  readonly problems: readonly Omit<Failure, "ok">[];
};
export type TraceQuery = { readonly account: string; readonly currency: string; readonly period: string };
export type TraceLine = {
  readonly entry: string;
  /** One-based position in the entry. */
  readonly line: number;
  readonly source: string;
  readonly date: string;
  readonly column: "opening" | "movement";
  readonly posting: Line;
  readonly reverses?: string;
  readonly reversedBy?: string;
  readonly replaces?: string;
  readonly replacedBy?: string;
};
export type Trace = {
  /** Null when the report omits the row because all of it is zero. */
  readonly row: TrialRow | null;
  readonly lines: readonly TraceLine[];
  readonly seal: Close["seal"] | null;
};

const snapshot = (to: Draft): Ledger => freeze({ book: to.book, records: to.records, closes: to.closes });

function recode<T>(code: Code, step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (error instanceof Refusal) throw new Refusal(code, error.message, error.details);
    throw error;
  }
}

function requireEdits(value: unknown): readonly unknown[] {
  if (Array.isArray(value) && value.length) return value;
  throw new Refusal("InvalidEdit", "edits must be a nonempty array");
}

function run(ledger: Ledger, values: readonly unknown[], actor: string, coded: boolean): { edits: Edit[]; after: Ledger } {
  const to = index(ledger);
  const resolve = (code: string) => {
    const id = to.codes.get(code);
    if (id === undefined)
      throw new Refusal("UnknownAccount", `Account code "${code}" is not in the chart`, {
        remedy: "Open the account first or use an existing code",
      });
    return id;
  };
  const edits = values.map((value, i) =>
    located({ edit: i + 1 }, () => {
      const edit = parseEdit(value, coded ? resolve : undefined);
      applyEdit(to, edit, actor);
      return edit;
    }),
  );
  return { edits, after: snapshot(to) };
}

/** Reversals that undo everything posted after `before`, newest first. Refuses if any would be illegal. */
function inverse(before: Ledger, after: Ledger, reason?: string): Edit[] {
  if (after.closes.length > before.closes.length) {
    const period = after.closes[before.closes.length]!.seal.period;
    throw new Refusal("PeriodClosed", `Closing ${period} cannot be undone`, {
      period,
      remedy: "Review an adjustment in an open period",
    });
  }
  const was = index(before);
  const now = index(after);
  const edits: Edit[] = [];
  const seen = new Set<string>();
  for (const { entry } of after.records.slice(before.records.length).reverse()) {
    const root = now.root.get(entry.id)!;
    if (seen.has(root)) continue;
    seen.add(root);
    const active = !now.inactive.has(root);
    if (active !== (was.root.has(root) && !was.inactive.has(root)))
      edits.push({ op: "reverse", target: entry.id, date: entry.date, reason: reason || `Undo ${entry.memo || entry.id}` });
  }
  run(after, edits, "preview", false);
  return edits;
}

function changeBetween(before: Ledger, after: Ledger, undoReason?: string): Change {
  const { book } = after;
  const scale = book.scales[book.functional]!;
  const posted = after.records.slice(before.records.length);
  type Net = { units: bigint; booked: bigint };
  const rows = new Map<string, { account: string; currency: string; before: Net; after: Net }>();
  const key = (line: Line) => `${line.currency}${line.account}`;
  for (const { entry } of posted)
    for (const line of entry.lines)
      rows.set(key(line), {
        account: line.account,
        currency: line.currency,
        before: { units: 0n, booked: 0n },
        after: { units: 0n, booked: 0n },
      });
  after.records.forEach(({ entry }, i) => {
    for (const line of entry.lines) {
      const row = rows.get(key(line));
      for (const net of row ? (i < before.records.length ? [row.before, row.after] : [row.after]) : []) {
        net.units += signed(line, "units");
        net.booked += signed(line, "booked");
      }
    }
  });
  const types = new Map(book.accounts.map((account) => [account.id, account.type]));
  const impact = new Map<string, bigint>();
  for (const { seal } of after.closes.slice(before.closes.length)) impact.set(seal.period, 0n);
  for (const { entry } of posted) {
    const period = periodOf(entry.date);
    const profit = entry.lines
      .filter((line) => ["income", "expense"].includes(types.get(line.account)!))
      .reduce((sum, line) => sum - signed(line, "booked"), 0n);
    impact.set(period, (impact.get(period) ?? 0n) + profit);
  }
  const periods = [...impact.keys()].sort();
  const next = nextToClose(after);
  const opened = book.accounts.slice(before.book.accounts.length).map((account) => account.id);
  const movements = [...rows.values()].sort(byAccount);
  const previous = attempt(() => inverse(before, after, undoReason));
  const balance = (net: Net, currency: string) => ({
    units: format(net.units, book.scales[currency]!),
    booked: format(net.booked, scale),
  });
  return {
    entries: posted.map(({ entry }) => entry.id).sort(compare),
    accounts: [...new Set([...movements.map((row) => row.account), ...opened])].sort(compare),
    movements: movements.map((row) => ({
      account: row.account,
      currency: row.currency,
      before: balance(row.before, row.currency),
      after: balance(row.after, row.currency),
    })),
    periods: Object.fromEntries(periods.map((period) => [period, period < next ? "closed" : "open"])),
    profitImpact: Object.fromEntries(periods.map((period) => [period, format(impact.get(period)!, scale)])),
    ...(previous.ok && previous.value.length ? { previous: previous.value } : {}),
  };
}

const proposalOf = (ledger: Ledger, edits: readonly Edit[], base = digest(ledger)): string =>
  digest({ book: ledger.book.id, base, edits, policy: POLICY, reportVersion: REPORT_VERSION });

export function createLedger(book: Book): Outcome<Ledger> {
  return attempt(() => snapshot(draft(recode("InvalidBook", () => parseBook(book)))));
}

/** Resolves and checks a batch without changing anything. */
export function preview(ledger: Ledger, edits: readonly DraftEdit[], options: Options = {}): Outcome<Preview> {
  return attempt(() => {
    const result = run(ledger, requireEdits(edits), "preview", true);
    const base = digest(ledger);
    return freeze({
      edits: result.edits,
      records: result.after.records.slice(ledger.records.length),
      change: changeBetween(ledger, result.after, options.undoReason),
      base,
      proposal: proposalOf(ledger, result.edits, base),
    });
  });
}

/** Commits exactly the previewed edits to the previewed ledger, or refuses the whole batch. */
export function apply(ledger: Ledger, edits: readonly Edit[], review: Review): Outcome<Applied> {
  return attempt(() => {
    const parsed = requireEdits(edits).map((edit, i) => located({ edit: i + 1 }, () => parseEdit(edit)));
    if (typeof review.actor !== "string" || !review.actor || !review.actor.isWellFormed())
      throw new Refusal("InvalidEdit", "actor must be nonempty Unicode text");
    if (proposalOf(ledger, parsed) !== review.proposal)
      throw new Refusal("ProposalMismatch", "The ledger, edits or policy differ from what was reviewed", {
        remedy: "Preview again and confirm the new proposal",
      });
    const { after } = run(ledger, parsed, review.actor, false);
    return freeze({ ledger: after, change: changeBetween(ledger, after, review.undoReason) });
  });
}

/** Proposes the reversals that compensate everything posted since `target`, an earlier state of this ledger. */
export function revert(ledger: Ledger, target: Ledger): Outcome<readonly Edit[]> {
  return attempt(() => {
    const continues = <T>(all: readonly T[], start: readonly T[]) =>
      start.length <= all.length && start.every((item, i) => item === all[i] || canonical(item) === canonical(all[i]));
    const settings = ({ accounts: _, ...rest }: Book) => canonical(rest);
    if (
      settings(ledger.book) !== settings(target.book) ||
      !continues(ledger.book.accounts, target.book.accounts) ||
      !continues(ledger.records, target.records) ||
      !continues(ledger.closes, target.closes)
    )
      throw new Refusal("UnrelatedLedger", "The target is not an earlier state of this ledger");
    return freeze(inverse(target, ledger));
  });
}

function requirePeriod(ledger: Ledger, value: string): string {
  const period = parsePeriod(value, "period");
  if (period < ledger.book.firstPeriod)
    throw new Refusal("InvalidDate", `${period} is before the book's first period ${ledger.book.firstPeriod}`);
  return period;
}

export function report(ledger: Ledger, period: string): Outcome<Report> {
  return attempt(() => freeze(buildReport(ledger, requirePeriod(ledger, period))));
}

/** Functional opening, debit, credit and closing totals across the trial balance. */
export function trialTotals(ledger: Ledger, period: string): Outcome<Totals> {
  return attempt(() => freeze(buildTrialTotals(ledger, requirePeriod(ledger, period))));
}

/** Every line behind one trial balance row, with its source and correction links. */
export function trace(ledger: Ledger, query: TraceQuery): Outcome<Trace> {
  return attempt(() => {
    const period = requirePeriod(ledger, query.period);
    if (!ledger.book.accounts.some((account) => account.id === query.account))
      throw new Refusal("UnknownAccount", `Account "${query.account}" is not in the chart`);
    const reversedBy = new Map<string, string>();
    const replacedBy = new Map<string, string>();
    for (const { entry, reverses, replaces } of ledger.records) {
      if (reverses !== undefined) reversedBy.set(reverses, entry.id);
      if (replaces !== undefined) replacedBy.set(replaces, entry.id);
    }
    const lines = ledger.records.flatMap(({ entry, reverses, replaces }) => {
      if (periodOf(entry.date) > period) return [];
      const links = {
        ...(reverses === undefined ? {} : { reverses }),
        ...(reversedBy.has(entry.id) ? { reversedBy: reversedBy.get(entry.id)! } : {}),
        ...(replaces === undefined ? {} : { replaces }),
        ...(replacedBy.has(entry.id) ? { replacedBy: replacedBy.get(entry.id)! } : {}),
      };
      return entry.lines.flatMap((posting, i): TraceLine[] =>
        posting.account === query.account && posting.currency === query.currency
          ? [
              {
                entry: entry.id,
                line: i + 1,
                source: entry.source,
                date: entry.date,
                column: periodOf(entry.date) < period ? "opening" : "movement",
                posting,
                ...links,
              },
            ]
          : [],
      );
    });
    const row = buildReport(ledger, period).trial.find(
      (candidate) => candidate.account === query.account && candidate.currency === query.currency,
    );
    const close = ledger.closes.find(({ seal }) => seal.period === period);
    return freeze({ row: row ?? null, lines, seal: close?.seal ?? null });
  });
}

function replayRecord(to: Draft, record: Posted): void {
  const { entry, reverses, replaces } = record;
  if (reverses === undefined) {
    if (replaces !== undefined && to.records.at(-1)?.reverses !== replaces)
      throw new Refusal("IntegrityFailure", `Entry "${entry.id}" replaces "${replaces}" without reversing it first`);
    post(to, entry, replaces);
    return;
  }
  reverse(to, { op: "reverse", target: reverses, date: entry.date, reason: entry.memo });
  if (canonical(to.records.at(-1)) !== canonical(record))
    throw new Refusal("IntegrityFailure", `Entry "${entry.id}" is not the exact reversal of "${reverses}"`);
}

function replayClose(to: Draft, close: Close): void {
  const { seal } = close;
  requireNext(to, seal.period);
  to.closes.push(close);
  const chart = { ...to.book, accounts: to.book.accounts.slice(0, close.accounts) };
  const expected = sealOf(chart, to, seal.period, seal.actor);
  const differs = (Object.keys(expected) as (keyof typeof expected)[]).filter((key) => expected[key] !== seal[key]);
  if (differs.length)
    throw new Refusal("IntegrityFailure", `The ${seal.period} seal does not match its ${differs.join(" and ")}`, {
      period: seal.period,
      differs,
    });
}

function inspect(ledger: Ledger): Integrity {
  const problems: Omit<Failure, "ok">[] = [];
  const checked = { records: 0, closes: 0 };
  const passes = (step: () => void): boolean => {
    const result = attempt(step);
    if (result.ok) return true;
    const { ok: _, ...problem } = result;
    problems.push(problem);
    return false;
  };
  let to: Draft | undefined;
  if (passes(() => (to = draft(ledger.book))) && to) {
    const book = to;
    for (let position = 0; position <= ledger.records.length; position++) {
      while (ledger.closes[checked.closes]?.records === position) {
        const close = ledger.closes[checked.closes++]!;
        passes(() => replayClose(book, close));
      }
      const record = ledger.records[position];
      if (!record) break;
      if (!passes(() => located({ entry: record.entry.id }, () => replayRecord(book, record)))) break;
      checked.records++;
    }
    if (checked.records === ledger.records.length && checked.closes < ledger.closes.length)
      problems.push({ code: "IntegrityFailure", message: "A close is out of order with the records it sealed" });
  }
  return { valid: problems.length === 0, checked, problems };
}

/** Replays every record and seal of a ledger, stored or live, against the same rules that admitted them. */
export function verifyIntegrity(ledger: unknown): Integrity {
  const parsed = attempt(() => recode("IntegrityFailure", () => parseLedger(ledger)));
  if (parsed.ok) return freeze(inspect(parsed.value));
  const { ok: _, ...problem } = parsed;
  return freeze({ valid: false, checked: { records: 0, closes: 0 }, problems: [problem] });
}

/** Loads stored JSON. Refuses it unless `verifyIntegrity` finds no problem. */
export function restore(value: unknown): Outcome<Ledger> {
  return attempt(() => {
    const ledger = recode("IntegrityFailure", () => parseLedger(value));
    const { problems } = inspect(ledger);
    if (problems.length)
      throw new Refusal("IntegrityFailure", problems[0]!.message, { problems, remedy: "Restore a verified copy" });
    return freeze(ledger);
  });
}
