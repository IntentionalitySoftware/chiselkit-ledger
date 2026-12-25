# ChiselKit Ledger

**Double-entry books that AI agents can help keep without being able to quietly rewrite them.**

> **Status: Phase 1.** This repository holds a pure TypeScript accounting engine, the locked Phase 0
> contract and schema it follows, and the hand-checked answers it is tested against. It is a library
> only: no storage, host, UI, importer, exporter, published package, deployment or CI workflow.

## The problem

An agent can read an invoice and draft a journal entry in seconds. The hard part is everything after:
who confirmed it, which exchange rate it used, whether a closed month can still change, and what
happens when someone fixes a mistake. A ledger that lets an agent "just edit the number" stops being a
record of what happened.

Here is the worked example in [the review sequence](fixtures/workflow.json):

1. **16 January.** Agent `jo` drafts a €100.00 consulting invoice. Editor `ann` confirms it at an
   explicitly agreed rate of 11/10, so receivables and sales are booked at exactly **$110.00**.
   The agent proposes; it never confirms its own posting.
2. **1 February.** Manager `pat` closes January. The close records a seal that hashes the book
   definition and January's statements (profit $110.00).
3. **6 February.** The customer pays **$112.00**. That receipt clears the €100.00 receivable at its
   carrying value of $110.00 and books a **$2.00 foreign-exchange gain in February**. Receivables end
   at zero, and January's seal is unchanged.

If anything was wrong, the fix would be a linked reversal or a correction in an open period, never an
in-place edit of January. The [contract](CONTRACT.md) spells out those rules, the fixtures pin the
exact answers above, and the engine reproduces every one of them.

## Use the engine

The engine is plain functions over a frozen JSON value. It has no runtime dependencies and never reads
a clock, locale, network or random source. Every function except `verifyIntegrity` returns
`{ ok: true, value }` or `{ ok: false, code, message, details }`. A refusal changes nothing.

```ts
import { apply, createLedger, preview, report } from "./src/index.ts";

const usd = (account: string, side: "D" | "C", units: string) =>
  ({ account, side, currency: "USD", units, booked: units }) as const;

const created = createLedger({
  id: "shop", functional: "USD", scales: { USD: 2 }, fiscalStartMonth: 1,
  firstPeriod: "2026-01", timeZone: "America/Chicago",
  accounts: [
    { id: "cash", code: "1000", path: "Assets:Cash", type: "asset", currencies: ["USD"] },
    { id: "sales", code: "4000", path: "Income:Sales", type: "income", currencies: ["USD"] },
  ],
});
if (!created.ok) throw new Error(created.message);

const reviewed = preview(created.value, [{
  op: "post",
  entry: {
    id: "sale-1", source: "till:0001", date: "2026-01-05", memo: "Counter sale",
    lines: [usd("cash", "D", "80.00"), usd("sales", "C", "80.00")],
  },
}]);
if (!reviewed.ok) throw new Error(reviewed.message);

const { edits, proposal } = reviewed.value; // Show reviewed.value.change to the person confirming.
const applied = apply(created.value, edits, { actor: "editor:ann", proposal });
if (!applied.ok) throw new Error(applied.message);

console.log(report(applied.value.ledger, "2026-01")); // profit "80.00", equity "80.00"
```

| Function | What it does |
| --- | --- |
| `createLedger(book)` | Checks the book definition and starts empty books. |
| `preview(ledger, edits)` | Checks one batch of `openAccount`, `post`, `reverse`, `correct` or `closePeriod`. Returns the resolved edits, the exact records and change, and a proposal digest. A line may give `accountCode` instead of `account`. |
| `apply(ledger, edits, { actor, proposal })` | Commits the reviewed batch whole and returns a new ledger. Different edits or a moved ledger give `ProposalMismatch`. |
| `report`, `trialTotals` | The monthly trial balance, profit and loss and balance sheet, plus functional trial totals. |
| `trace(ledger, { account, currency, period })` | The lines behind one trial row, with sources, reversal and correction links, and the seal if the month is closed. |
| `revert(ledger, earlier)` | Proposes the reversals that undo everything since an earlier state, or refuses. It never commits. |
| `verifyIntegrity(ledger)` | Replays every record and seal, and lists problems. |
| `restore(json)` | Loads stored JSON and refuses it if `verifyIntegrity` finds a problem. Always use it for stored books. |

`edit` and `line` in refusal details are one-based, and most refusals include a `remedy`.

### Choices the contract leaves open

- **Reversal identity.** The locked `reverse` edit has no ID or source, so both are `reversal:<entry ID>`.
  That prefix is reserved. The reason becomes the reversal's memo.
- **Undoing a reversal.** A reversal can itself be reversed once, which puts the original entry back in force.
- **Settlements.** A carried line is settled in full, once, at its own basis. A settled entry cannot be
  reversed or corrected until its settlement is reversed. A reversal or settlement cannot predate its target.
- **Undo reasons.** The contract gives no rule for the reason text in `previous`. Pass `undoReason`, or get
  `Undo <memo>`. The fixture comparison passes the fixture's own two phrases; everything else is computed.
- **Provenance.** Records keep the source, reason and correction links. A seal keeps its closing actor.
  Proposer, approval, time and transaction IDs belong to Brain's journal, not here.

### Limits

- **Roles, retries and time are the host's job.** The engine records the actor it is given. It does not check
  who may post or close, whether a month has ended, or whether the time zone name is real.
- **What integrity checks can see.** Replay finds broken rules, and seals find any change to a closed month's
  statements or chart. Some rewrites still look valid: a memo, source or day within any month, and matching
  functional-currency amounts in an open month. Compare `digest(ledger)` or Brain's journal digest for those.
- **Same-currency foreign entries** may reduce a balance without `carrying`, as the contract allows. The
  engine then uses the reviewed rate and does not mark any invoice settled.
- **No archive or rename.** The contract mentions both, but the locked schema has no edit for either.
- **Not here yet:** `describe`, truncated changes, `changesSince`, CSV, Beancount and QuickBooks files,
  partial settlement, revaluation, and tests in browsers or workerd.
- **Size.** Each call reads the whole book. On an M4 Mac mini, previewing one entry against 10,000 took about
  75 ms. That is one observation, not a supported limit.

## What is here today

| File | What it is |
| --- | --- |
| [src/](src/) | The engine. [src/index.ts](src/index.ts) is the public surface. |
| [tests/](tests/) | Locked answers, contract cards, refusals, tampering and committed-seed books. |
| [CONTRACT.md](CONTRACT.md) | The Phase 0 review contract: Ledger/Brain/host boundary, entries and money, review and correction, statements and close, acceptance cards, interchange with Sheet, Beancount and QuickBooks Online CSV. |
| [ledger.schema.json](ledger.schema.json) | JSON Schema 2020-12. The root is one resolved domain edit; `$defs` freeze the book, line, report, seal and domain-change shapes. Not an RPC or Brain interface. |
| [fixtures/workflow.json](fixtures/workflow.json) | The three reviewed steps above (T1 invoice, T2 close, T3 receipt) with their exact changes. |
| [fixtures/](fixtures/) | The [book](fixtures/book.json), [January](fixtures/january.json) and [February](fixtures/february.json) statements, the January [seal](fixtures/seal.json) and [rounding vectors](fixtures/rounding.csv). |
| [verify/fixtures.py](verify/fixtures.py) | Checks the static examples against the schema and independent integer arithmetic. It does not run transactions. |
| [verify/oracle.py](verify/oracle.py) and [oracle/](oracle/) | Compares hand-written [facts](oracle/facts.bean) with [expected totals](oracle/expected.csv) using Beancount and Beanquery as external programs only. |
| [verify/engine.ts](verify/engine.ts) and [verify/engine.py](verify/engine.py) | Export real engine output, then check it with separate Python arithmetic, the locked schema and the external programs. |
| [LICENSES.md](LICENSES.md) | Dependency and reference inventory, including the license evidence for every pinned verification wheel. |

## Run the engine tests

With Node 24 or later. `npm ci` installs only the type checker.

```sh
npm ci
npm run typecheck
npm test
```

## Reproduce the pinned checks on the Mac

From the repository root, using installed CPython 3.13.11 (arm64), uv 0.9.28 and `shasum`.
The setup downloads only [pinned wheels](LICENSES.md) into two fresh environments outside the
repository. No compiler, system installation, credentials or hosted services needed. The checks
after setup are offline; keep `v` set to reuse those environments. Run only against trusted fixtures.

```sh
set -eu
shasum -a 256 -c verify/inputs.sha256
v=$(mktemp -d "${TMPDIR:-/tmp}/ledger-check.XXXXXXXX")
for pair in check:contract cli:oracle; do
  envdir="$v/${pair%:*}"
  uv venv --no-python-downloads --python 3.13.11 "$envdir"
  uv pip install --python "$envdir/bin/python" --only-binary :all: --require-hashes -r "verify/${pair#*:}.lock"
done
"$v/check/bin/python" -I verify/fixtures.py
"$v/check/bin/python" -I verify/oracle.py "$v/cli/bin"
node verify/engine.ts > "$v/engine.json"
"$v/check/bin/python" -I verify/engine.py "$v/engine.json" "$v/cli/bin"
```

The wheel pins in `verify/*.lock` are for macOS on Apple silicon. On other platforms the
hash-locked install is expected to refuse different wheels; do not edit the pins to make it pass.
The `shasum -a 256 -c verify/inputs.sha256` input hash check works anywhere `shasum` is available.

A passing run prints six passing fixture tests, then
`beanquery 0.2.0, beancount 3.2.3: all 5 date/account/currency rows match`, the two detected
balanced-penny mismatches and the rejected unbalanced entry. The last two commands check the engine
itself and report 7 books, 453 entries and 31 seals matching.

## Evidence and limits

Phase 1 engine, on Apple silicon with Node 24.24.0, 2026-12-24 (Chicago):

| Check | Observed |
| --- | --- |
| Locked answers | The invoice, close and receipt reproduce every fixture change, both statements and both seal digests exactly. All six rounding vectors book through real postings, and each is refused when a cent is wrong. |
| Seeded books | Six committed seeds run six months of sales, refunds, foreign bills, settlements, corrections, voids and closes. After every step the books balance and closed months are unchanged. Undo restores every balance, and replay gives identical bytes. |
| Separate arithmetic | `verify/engine.py` rebuilds records, changes, inverses, statements and digests from the edits alone. All 7 books match and validate against the locked schema. |
| External overlap | Beancount and Beanquery return the five locked rows from the engine's own postings, and agree with every account closing balance in all 7 books. A balanced one-cent change is detected. |

Phase 0 answers, on Apple silicon, 2026-12-15 (Chicago):

| Check | Observed |
| --- | --- |
| Draft 2020-12 and examples | Six test groups passed: schema/shape, malformed controls, six exact fractional rounding vectors, posting cross-check, review/seal links and hand-statement/diff identities. Mutating January profit by a cent changed the seal. |
| Independent overlap | Beancount 3.2.3 accepted [hand-authored facts](oracle/facts.bean). Beanquery 0.2.0 returned all five [expected rows](oracle/expected.csv) in [query](oracle/totals.bql) order by date/account/currency. Account paths match [the book](fixtures/book.json); signed USD is debit positive. |
| Balanced wrong answer | The checker accepted a temporary $112.01 receipt and $2.01 gain as balanced. Comparison reported **both** cash `112.00 → 112.01` and gain `-2.00 → -2.01`. The test requires those exact mismatches; an unrelated failure cannot pass it. |
| Unbalanced control | With only the cash changed, `bean-check` rejected the entry as not balancing. |

**Deviation register:** No unexplained differences. External tools check functional postings only.
Original units and rate metadata, policy, approvals and close are not certified by that comparison.
`fixtures.py` checks static answers, not transactions. The contract cards for retry, access, receipts,
paging and catch-up belong to Brain and the host, and have not run. Nor have CSV round trip, actual
exporter parity, QBO import or Sheet reconciliation. No compatibility claim.

Hashes cover contract, schema, inventory, mappings, oracle input, query, exact answers and wheel pins.
Never regenerate answers from program output or refresh hashes automatically. Investigate differences,
record the reason here, hand-review any changed answers, then update only the reviewed pins.

**Pin change, 2026-12-24:** only the `LICENSES.md` hash moved. That file still called the repository
private and said no open-source grant was made. It now records the MIT License and the type-checking
packages. No third-party entry, contract, schema, fixture, oracle or lock pin changed.

Specification references, by SHA-256: ChiselKit Standard (approved 2026-12-15)
`8d8cbc8063ab46ac04c5dee1263a829400bb7c33bbd726da92257a413f80d44f`;
Ledger v1 gameplan `9b799183440c2a3fbea99860b0ef27c4195f2cc54fa6d636a95bd854503fe2c7`.
The Standard governs the Brain/host split.

## License and attribution

The engine, specification, examples and verification work are original and available under the
[MIT License](LICENSE). Beancount and Beanquery (GPL) run only as external command-line
oracles in a separate, disposable environment and are never imported or bundled. TatSu-LTS carries an
additional acknowledgment clause and must not be reused or bundled. See [LICENSES.md](LICENSES.md)
for the full inventory and the reference-only repositories, including rustledger, which is excluded.

---

## ChiselKit

ChiselKit is a family of headless, deterministic document and tool engines built for both AI agents and people:

- [ChiselKit Brain](https://github.com/IntentionalitySoftware/chiselkit-brain) — Optional TypeScript runtime for journals, snapshots, undo, and external jobs.
- [ChiselKit Calendar](https://github.com/IntentionalitySoftware/chiselkit-calendar) — Headless RFC 5545 calendar, recurrence, time-zone, and slot-finding engine.
- [ChiselKit Deck](https://github.com/IntentionalitySoftware/chiselkit-deck) — Early prototypes for measured-fit slide layouts and editable PPTX/PDF export.
- [ChiselKit Diagram](https://github.com/IntentionalitySoftware/chiselkit-diagram) — Feasibility research and plan for semantic graph editing and layout.
- [ChiselKit Doc](https://github.com/IntentionalitySoftware/chiselkit-doc) — Headless Word and Markdown review engine with proposals and replay.
- [ChiselKit Ledger](https://github.com/IntentionalitySoftware/chiselkit-ledger) — Phase 0 contract and verified fixtures for double-entry accounting.
- [ChiselKit Plan](https://github.com/IntentionalitySoftware/chiselkit-plan) — Stage 0 specification and verified reference for project scheduling.
- [ChiselKit Sheet](https://github.com/IntentionalitySoftware/chiselkit-sheet) — Headless Rust/WASM spreadsheet engine compatible with Excel formulas.
- [ChiselKit Video](https://github.com/IntentionalitySoftware/chiselkit-video) — Headless timeline editor prototype with deterministic render planning.
