import { isDate, isPeriod } from "./dates.ts";
import { located, Refusal } from "./outcome.ts";
import type { Account, Book, Close, Code, Edit, Entry, Line, Posted, Rate, Reverse, Seal } from "./types.ts";

type Fields = Record<string, unknown>;
/** Maps an account code to its stable ID; absent when only resolved edits are accepted. */
export type Resolve = (code: string) => string;

const refuse = (path: string, expected: string, code: Code = "InvalidEdit"): never => {
  throw new Refusal(code, `${path} must be ${expected}`, { path });
};

function fields(value: unknown, path: string, required: string[], optional: string[] = []): Fields {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return refuse(path, "an object");
  const object = value as Fields;
  for (const key of required) if (!Object.hasOwn(object, key)) refuse(`${path}.${key}`, "present");
  for (const key of Object.keys(object))
    if (!required.includes(key) && !optional.includes(key)) refuse(`${path}.${key}`, "absent: the field is unknown");
  return object;
}

function text(value: unknown, path: string, empty = false): string {
  if (typeof value !== "string" || (!empty && value === "") || !value.isWellFormed())
    return refuse(path, empty ? "Unicode text" : "nonempty Unicode text");
  return value;
}

function choice<T extends string>(value: unknown, path: string, allowed: readonly T[]): T {
  return allowed.includes(value as T) ? (value as T) : refuse(path, `one of ${allowed.join(", ")}`);
}

function match(value: unknown, path: string, pattern: RegExp, expected: string, code?: Code): string {
  return typeof value === "string" && pattern.test(value) ? value : refuse(path, expected, code);
}

function list<T>(value: unknown, path: string, least: number, item: (value: unknown, path: string) => T): T[] {
  if (!Array.isArray(value) || value.length < least) return refuse(path, `an array of at least ${least}`);
  return Array.from(value, (element, i) => item(element, `${path}[${i}]`));
}

function integer(value: unknown, path: string, least: number, most = Number.MAX_SAFE_INTEGER): number {
  return Number.isSafeInteger(value) && (value as number) >= least && (value as number) <= most
    ? (value as number)
    : refuse(path, `an integer from ${least} to ${most}`);
}

const currency = (value: unknown, path: string) => match(value, path, /^[A-Z]{3}$/, "a three-letter currency code");
const hash = (value: unknown, path: string) => match(value, path, /^[0-9a-f]{64}$/, "a lowercase SHA-256");
const amount = (value: unknown, path: string) =>
  typeof value === "string" ? value : refuse(path, "a decimal string, not a number", "InvalidAmount");

function date(value: unknown, path: string): string {
  return typeof value === "string" && isDate(value)
    ? value
    : refuse(path, "a real calendar date as YYYY-MM-DD", "InvalidDate");
}

export function period(value: unknown, path: string): string {
  return typeof value === "string" && isPeriod(value) ? value : refuse(path, "a month as YYYY-MM", "InvalidDate");
}

export function parseAccount(value: unknown, path: string): Account {
  const from = fields(value, path, ["id", "code", "path", "type", "currencies"]);
  const currencies = list(from.currencies, `${path}.currencies`, 1, currency);
  if (new Set(currencies).size !== currencies.length) refuse(`${path}.currencies`, "free of duplicates");
  return {
    id: text(from.id, `${path}.id`),
    code: text(from.code, `${path}.code`),
    path: text(from.path, `${path}.path`),
    type: choice(from.type, `${path}.type`, ["asset", "liability", "equity", "income", "expense"]),
    currencies,
  };
}

export function parseBook(value: unknown): Book {
  const from = fields(value, "book", [
    "id",
    "functional",
    "scales",
    "fiscalStartMonth",
    "firstPeriod",
    "timeZone",
    "accounts",
  ]);
  const functional = currency(from.functional, "book.functional");
  const given = from.scales;
  if (given === null || typeof given !== "object" || Array.isArray(given)) return refuse("book.scales", "an object");
  const scales = Object.fromEntries(
    Object.entries(given).map(([key, scale]) => [
      currency(key, `book.scales key "${key}"`),
      integer(scale, `book.scales.${key}`, 0, 3),
    ]),
  );
  if (!Object.hasOwn(scales, functional)) refuse(`book.scales.${functional}`, "present for the functional currency");
  return {
    id: text(from.id, "book.id"),
    functional,
    scales,
    fiscalStartMonth: integer(from.fiscalStartMonth, "book.fiscalStartMonth", 1, 12),
    firstPeriod: period(from.firstPeriod, "book.firstPeriod"),
    timeZone: text(from.timeZone, "book.timeZone"),
    accounts: list(from.accounts, "book.accounts", 0, parseAccount),
  };
}

function parseRate(value: unknown, path: string): Rate {
  const from = fields(value, path, ["n", "d", "source", "date"]);
  const component = (key: "n" | "d") =>
    match(from[key], `${path}.${key}`, /^[1-9][0-9]{0,17}$/, "a positive integer string of at most 18 digits", "InvalidRate");
  return {
    n: component("n"),
    d: component("d"),
    source: text(from.source, `${path}.source`),
    date: date(from.date, `${path}.date`),
  };
}

function parseLine(value: unknown, path: string, resolve: Resolve | undefined): Line {
  const coded = resolve && typeof value === "object" && value !== null && Object.hasOwn(value, "accountCode");
  const key = coded ? "accountCode" : "account";
  const from = fields(value, path, [key, "side", "currency", "units", "booked"], ["rate", "carrying", "kind"]);
  const name = text(from[key], `${path}.${key}`);
  const line: Line = {
    account: coded ? resolve(name) : name,
    side: choice(from.side, `${path}.side`, ["D", "C"]),
    currency: currency(from.currency, `${path}.currency`),
    units: amount(from.units, `${path}.units`),
    booked: amount(from.booked, `${path}.booked`),
    ...(from.rate === undefined ? {} : { rate: parseRate(from.rate, `${path}.rate`) }),
    ...(from.kind === undefined ? {} : { kind: choice<NonNullable<Line["kind"]>>(from.kind, `${path}.kind`, ["realizedFx", "rounding"]) }),
  };
  if (from.carrying === undefined) return line;
  const carrying = fields(from.carrying, `${path}.carrying`, ["entry", "line"]);
  return {
    ...line,
    carrying: {
      entry: text(carrying.entry, `${path}.carrying.entry`),
      line: integer(carrying.line, `${path}.carrying.line`, 1),
    },
  };
}

function parseEntry(value: unknown, path: string, resolve?: Resolve): Entry {
  const from = fields(value, path, ["id", "source", "date", "memo", "lines"]);
  let position = 0;
  return {
    id: text(from.id, `${path}.id`),
    source: text(from.source, `${path}.source`),
    date: date(from.date, `${path}.date`),
    memo: text(from.memo, `${path}.memo`, true),
    lines: list(from.lines, `${path}.lines`, 2, (line, at) =>
      located({ line: ++position }, () => parseLine(line, at, resolve)),
    ),
  };
}

function parseReverse(value: unknown, path: string): Reverse {
  const from = fields(value, path, ["op", "target", "date", "reason"]);
  return {
    op: choice(from.op, `${path}.op`, ["reverse"]),
    target: text(from.target, `${path}.target`),
    date: date(from.date, `${path}.date`),
    reason: text(from.reason, `${path}.reason`),
  };
}

export function parseEdit(value: unknown, resolve?: Resolve): Edit {
  const op = value !== null && typeof value === "object" ? (value as Fields).op : undefined;
  switch (choice(op, "edit.op", ["openAccount", "post", "reverse", "correct", "closePeriod"])) {
    case "openAccount":
      return { op: "openAccount", account: parseAccount(fields(value, "edit", ["op", "account"]).account, "account") };
    case "post":
      return { op: "post", entry: parseEntry(fields(value, "edit", ["op", "entry"]).entry, "entry", resolve) };
    case "reverse":
      return parseReverse(value, "edit");
    case "correct": {
      const from = fields(value, "edit", ["op", "reverse", "replacement"]);
      return {
        op: "correct",
        reverse: parseReverse(from.reverse, "reverse"),
        replacement: parseEntry(from.replacement, "replacement", resolve),
      };
    }
    case "closePeriod":
      return { op: "closePeriod", period: period(fields(value, "edit", ["op", "period"]).period, "period") };
  }
}

function parsePosted(value: unknown, path: string): Posted {
  const from = fields(value, path, ["entry"], ["reverses", "replaces"]);
  return {
    entry: parseEntry(from.entry, `${path}.entry`),
    ...(from.reverses === undefined ? {} : { reverses: text(from.reverses, `${path}.reverses`) }),
    ...(from.replaces === undefined ? {} : { replaces: text(from.replaces, `${path}.replaces`) }),
  };
}

function parseSeal(value: unknown, path: string): Seal {
  const from = fields(value, path, ["period", "cutoff", "actor", "policy", "reportVersion", "chart", "statements"]);
  return {
    period: period(from.period, `${path}.period`),
    cutoff: date(from.cutoff, `${path}.cutoff`),
    actor: text(from.actor, `${path}.actor`),
    policy: text(from.policy, `${path}.policy`),
    reportVersion: text(from.reportVersion, `${path}.reportVersion`),
    chart: hash(from.chart, `${path}.chart`),
    statements: hash(from.statements, `${path}.statements`),
  };
}

function parseClose(value: unknown, path: string): Close {
  const from = fields(value, path, ["seal", "accounts", "records"]);
  return {
    seal: parseSeal(from.seal, `${path}.seal`),
    accounts: integer(from.accounts, `${path}.accounts`, 0),
    records: integer(from.records, `${path}.records`, 0),
  };
}

export function parseLedger(value: unknown): { book: Book; records: Posted[]; closes: Close[] } {
  const from = fields(value, "ledger", ["book", "records", "closes"]);
  return {
    book: parseBook(from.book),
    records: list(from.records, "records", 0, parsePosted),
    closes: list(from.closes, "closes", 0, parseClose),
  };
}
