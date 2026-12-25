export type AccountType = "asset" | "liability" | "equity" | "income" | "expense";
export type Account = {
  readonly id: string;
  readonly code: string;
  readonly path: string;
  readonly type: AccountType;
  readonly currencies: readonly string[];
};
export type Book = {
  readonly id: string;
  readonly functional: string;
  readonly scales: Readonly<Record<string, number>>;
  readonly fiscalStartMonth: number;
  readonly firstPeriod: string;
  readonly timeZone: string;
  readonly accounts: readonly Account[];
};
export type Rate = { readonly n: string; readonly d: string; readonly source: string; readonly date: string };
export type Line = {
  readonly account: string;
  readonly side: "D" | "C";
  readonly currency: string;
  readonly units: string;
  readonly booked: string;
  readonly rate?: Rate;
  readonly carrying?: { readonly entry: string; readonly line: number };
  readonly kind?: "realizedFx" | "rounding";
};
export type Entry = {
  readonly id: string;
  readonly source: string;
  readonly date: string;
  readonly memo: string;
  readonly lines: readonly Line[];
};
export type Reverse = {
  readonly op: "reverse";
  readonly target: string;
  readonly date: string;
  readonly reason: string;
};
export type Edit =
  | { readonly op: "openAccount"; readonly account: Account }
  | { readonly op: "post"; readonly entry: Entry }
  | Reverse
  | { readonly op: "correct"; readonly reverse: Reverse; readonly replacement: Entry }
  | { readonly op: "closePeriod"; readonly period: string };

export type DraftLine = Line | (Omit<Line, "account"> & { readonly accountCode: string });
export type DraftEntry = Omit<Entry, "lines"> & { readonly lines: readonly DraftLine[] };
export type DraftEdit =
  | Exclude<Edit, { op: "post" | "correct" }>
  | { readonly op: "post"; readonly entry: DraftEntry }
  | { readonly op: "correct"; readonly reverse: Reverse; readonly replacement: DraftEntry };

export type Balance = { readonly units: string; readonly booked: string };
export type Movement = {
  readonly account: string;
  readonly currency: string;
  readonly before: Balance;
  readonly after: Balance;
};
export type Change = {
  readonly entries: readonly string[];
  readonly accounts: readonly string[];
  readonly movements: readonly Movement[];
  readonly periods: Readonly<Record<string, "open" | "closed">>;
  readonly profitImpact: Readonly<Record<string, string>>;
  readonly previous?: readonly Edit[];
};
export type Totals = readonly [opening: string, debits: string, credits: string, closing: string];
export type TrialRow = {
  readonly account: string;
  readonly currency: string;
  readonly units: Totals;
  readonly booked: Totals;
};
export type Report = {
  readonly period: string;
  readonly trial: readonly TrialRow[];
  readonly income: string;
  readonly expense: string;
  readonly profit: string;
  readonly assets: string;
  readonly liabilities: string;
  readonly capital: string;
  readonly priorEarnings: string;
  readonly yearProfit: string;
  readonly equity: string;
};
export type Seal = {
  readonly period: string;
  readonly cutoff: string;
  readonly actor: string;
  readonly policy: string;
  readonly reportVersion: string;
  readonly chart: string;
  readonly statements: string;
};

/** An immutable entry plus its links. `reverses` and `replaces` hold the predecessor's entry ID. */
export type Posted = { readonly entry: Entry; readonly reverses?: string; readonly replaces?: string };
/** A seal plus how many accounts and records the book held when it was written. */
export type Close = { readonly seal: Seal; readonly accounts: number; readonly records: number };
/** The whole domain state: plain JSON, append-only. Balances and reports are always derived. */
export type Ledger = {
  readonly book: Book;
  readonly records: readonly Posted[];
  readonly closes: readonly Close[];
};

export type Code =
  | "AlreadyReversed"
  | "AlreadySettled"
  | "BasisMismatch"
  | "CloseOutOfOrder"
  | "DuplicateAccount"
  | "DuplicateEntry"
  | "DuplicateSource"
  | "IntegrityFailure"
  | "InvalidAmount"
  | "InvalidBook"
  | "InvalidDate"
  | "InvalidEdit"
  | "InvalidRate"
  | "MissingBasis"
  | "PeriodClosed"
  | "ProposalMismatch"
  | "ReservedIdentity"
  | "Unbalanced"
  | "UnknownAccount"
  | "UnknownEntry"
  | "UnrelatedLedger"
  | "WrongCurrency";
/** `edit` and `line` are one-based. */
export type Details = {
  readonly edit?: number;
  readonly line?: number;
  readonly remedy?: string;
  readonly [key: string]: unknown;
};
export type Failure = {
  readonly ok: false;
  readonly code: Code;
  readonly message: string;
  readonly details?: Details;
};
export type Outcome<T> = { readonly ok: true; readonly value: T } | Failure;
