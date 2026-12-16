# Ledger v1 · Phase 0 review contract

**Specification, not an implementation.** Ledger owns booked facts; Sheet owns projections.
The three product defaults are **explicit FX**, **editor-confirmed posting and manager-only final close**,
and **QuickBooks Online US journal-entry CSV**. No unattended agent posting, reopening or live revaluation.

## Boundary

| Owner | Required behavior, not proposed API signatures |
| --- | --- |
| Ledger | A future **in-isolate, portable TypeScript `BackendAdapter`**. Pure deterministic accounting decisions, exact `bigint` arithmetic, semantic edits, statement data, close seals, domain changes, legal compensations, trace and domain integrity checks. No storage, host imports, network, DOM, implicit clock, locale, time zone or randomness. Use supplied IDs, time, zone and entropy. |
| `@chiselkit/brain` | Common protocol and generated contract, ordered `tx` and content digest, tenant and role checks, keyed receipts and conflicts, atomic journal, snapshots and verified replay, bounded `ChangeSet` and `changesSince`, typed outcomes, history, fork, migration and tombstones. Brain's host adapters own serialization, storage and durable flush (including receipt chunking), not Ledger. Brain core itself has no Cloudflare dependency. |
| Hosts | Brain's Cloudflare adapter: one SQLite DO per book behind a private service binding, no public routes. Brain's Node adapter: local SQLite. CanvasView owns identity, consent, pending calls, access to the binding, browser/agent gateway, fan-out and Sheet orchestration. Neither engine nor protocol core broadcasts. |

[ledger.schema.json](ledger.schema.json) is JSON Schema 2020-12. Root = one resolved **domain edit**;
`$defs` also freeze book, line, report, seal and full domain change shapes. This is **not** a Brain
interface, RPC envelope or generated `contract.ts`. The examples' T0…T3 labels, role prefixes and review
metadata are test notation, not wire encodings. Bind common fields, hashes and methods to Brain's published
contract later; do not invent a second protocol. Future release gates include measured bounds in a 128 MB
isolate, typed size errors, a commit-pinned generated contract and local workerd verification. No limits
on host request sizes, timing or throughput have been measured here.

## Book, entries and money

One entity per book. Fix functional currency, currency scales, local time zone, initial month and fiscal
start month at creation. Periods are calendar months; effective dates are local Gregorian `YYYY-MM-DD`,
not derived from approval time. Historical reads, exports and reports also pin `at: tx` (what was known).
Unique account codes resolve to stable IDs at preview. Preserve type and permitted currencies; changes
to display paths never rekey history. Retire accounts by archival, not deletion.

An entry is immutable: distinct business ID, namespaced source identity, effective date, memo, at least
two ordered lines. Address a line by entry ID and **one-based** position. `D`/`C` supplies direction;
both `units` (original) and `booked` (functional) are positive. Reject archived or unknown accounts,
wrong currencies, duplicate IDs and duplicate sources within a batch or the book, **including reversed
facts**. A new request key never buys another use of a source. A correction uses a new source revision,
links to its predecessor and leaves the old source reserved.

- JSON and SQLite amounts are plain decimal **strings**, exactly the pinned scale (0–3); e.g. `"1501"`
  JPY, `"1.235"` KWD, `"110.00"` USD. No signs on postings, exponent, grouping, extra precision,
  zero posting or negative zero. A posting is at most `999999999999999999` **minor units**. Aggregate
  as unrounded `bigint`, never `Number`, float, or SQLite numeric aggregation. Report and change nets
  may be signed and exceed a posting's bound. The schema checks lexical shape; scale, bound, mappings,
  references, equality, authorization and history are contextual rules.
- Functional lines have equal `units` and `booked` and no rate. Foreign lines require a reduced positive
  ratio `n/d` of functional **major** units per original major unit, rate source and date. Components
  are integer strings of at most 18 digits. For original minor units `u`, source scale `s` and functional
  scale `f`, book `roundEven(u × n × 10^f / (d × 10^s))` once. At exactly half choose the even integer.
  Persist the reviewed result; reject a discrepancy, missing basis or rounding to zero.
- Functional debits equal credits **per entry**, not just per batch. For one original currency, original
  debits must also equal credits. Never net unlike originals. For mixed-currency settlement, identify
  the carrying line and its booked basis; use that basis on release, not a new price for the receivable.
  Show any realized gain/loss or rounding as an explicit reviewed functional line. No balancing plug,
  inventory lots, automatic revaluation or consolidation. The acceptance case settles the identified
  line in full; no partial-allocation policy is inferred from it.

## Review, provenance and correction

`describe(budget)` provides a bounded chart, periods, capabilities and limits. Preview a batch of
`openAccount`, `post`, `reverse`, `correct` or `closePeriod` against a known base, without committing
or consuming a key. Resolve all account and entry identities, including IDs and reserved source links
for compensating records, **before** approval. Return exact movements, period status and profit impact,
or identify the offending edit/line or row, cause and remedy. Bind review to the book, base, resolved
ordered edits and applicable policy via a proposal digest. Revalidate the same facts on apply.

1. Every call uses fresh versioned caller context pinned to organization, container, book, actor and role.
   Check tenancy and authorization **before** receipt access. Only a scoped editor confirms the exact
   posting; closing requires a manager. A viewer cannot write. An agent may propose, never self-confirm.
2. CanvasView persists the pending request before calling. Require `requestId`, reviewed `baseTx` and
   proposal digest on approved mutations even where the generic protocol allows an omitted base.
   With the same authorized identity, key and canonical payload, replay the original receipt **before**
   checking for a stale base. Refreshed context time does not change identity. Different payload under
   that key → `RequestMismatch`. New key with a moved base → `Conflict`; preview and approve again.
3. One atomic commit or none. Failures before commit consume no key. Retry uncertain delivery unchanged.
   Brain acknowledges only after durable commit; record the trusted actor and timestamp on every tx,
   plus proposer, approval and source links. `head()` is cheap. `lastEdited` and `trace` connect a
   reported value to lines, origins, corrections, actor and approval. `verifyIntegrity` covers balancing,
   basis, sources, indexes, projection and seals alongside Brain's journal/digest continuity.
4. Reverse once with linked opposite sides, identical amounts, rate and basis, reason and an open date.
   Correct atomically with a reversal and replacement; no in-place edit. An inverse is a **proposal**,
   never permission to post. `revertTo(tx)` must be one approved compensating transaction or fail in
   full. If replaying an inverse would reopen a period or rewrite closed facts, return `PeriodClosed`;
   require an explicitly reviewed open-period adjustment. Restoring a canvas checkpoint never posts.

Use Brain's `{ok:true,value}` or `{ok:false,code,message,details?}`. Domain rejection categories include
`Unbalanced`, `InvalidAmount`, `MissingBasis`, `DuplicateSource`, `AlreadyReversed`, `PeriodClosed`,
`CloseOutOfOrder` and `ImportTooLarge`. Fix inputs and review again; do not retry a changed payload
against a committed key. Common `TenantMismatch`, `Deleted`, `EngineMismatch` (explicit migration only)
and retryable `EngineUnavailable` stay with Brain. A fork at a pin is a distinct book and tenant pin,
not an unlock. Tombstoning precedes erasure; retries cannot recreate it.

## Statements, close and exact change

Trial rows are sorted by `(account ID, original currency)` in bytewise UTF-8 order, omitting all-zero
rows. Both arrays are `[opening, debits, credits, closing]`; movement columns are nonnegative, and
opening/closing and change balances use **debit minus credit**. Show functional totals separately;
never consolidate original amounts across currencies. Income and expense are normal-side period
movements; profit = income − expense. Assets = liabilities + equity. Equity includes posted capital,
prior-year earnings and fiscal year-to-date profit, each once. A fiscal boundary changes the earnings
classification, not historical postings.

Close only the next contiguous month, through its last local day inclusive. Record manager, cutoff,
reviewed head and resulting tx (Brain pins), policy and report versions, chart and statements digests.
The seal hashes the complete book definition at close and the combined monthly statement packet,
respectively: lowercase SHA-256 over compact UTF-8 JSON with sorted object keys and ordered arrays
(schema keys and currency codes are ASCII; no float values). This is **not** Brain's head digest.
Close posts no entry. Reject late postings, imports, backdated corrections and automatic undo through
the cutoff. Historical statements retain their original chart and version.

Each full domain change lists new entries and affected account IDs, one exact before/after pair per
affected account/currency, affected effective months with resulting status and functional profit impact.
IDs and movements use stable ID order. Later cumulative views depend on earlier affected months.
Include legal inverse edits in `previous` when they fit; never provide an automatic inverse for a close.
When cut to `diffLimit`, Brain supplies `counts`, `truncated:true` and a tx-pinned path to full detail;
never infer zero for omitted data. CanvasView broadcasts in tx order. `changesSince(tx)` returns the
ordered suffix or `ChangesUnavailable` with reason `gap`, `size` or `release`; reload the affected
view at a fresh head on any of those reasons.

## Acceptance cards

Read [the review sequence](fixtures/workflow.json) against [the mapped chart](fixtures/book.json).
The hand-calculated [January](fixtures/january.json) packet is identical at T1, T2 and T3. T2 is the
[seal](fixtures/seal.json) over T1. [February](fixtures/february.json) is read at T3.

| Step | Functional debit | Functional credit | Required result |
| --- | --- | --- | --- |
| T1, Jan 16 | Receivable €100 × 11/10 = $110 | Sales €100 = $110 | Trial $110 each side; profit and equity $110 |
| T2, Feb 1 | — | — | January closed, no new movement or profit |
| T3, Feb 6 | Cash $112 | Receivable €100 at $110; FX gain $2 | Trial movement $112 each side; receivable €0/$0; February profit $2; cash and equity $112 |

**Future behavioral controls, not executable results.** Unless a commit is specified, the head and
facts do not change. Exercise each variant against the named pin, independently.

| Probe | Expected |
| --- | --- |
| Agent submits T1 itself; editor tries T2; viewer retries a known key; wrong book context | Deny before exposing any receipt; wrong tenant → `TenantMismatch` |
| Preview T3 at T1, then close January before applying | `Conflict` at T2; re-preview and confirm |
| Retry T3 after lost reply using original base and key; then change amount under that key | Original T3 receipt exactly once; changed payload → `RequestMismatch` |
| New key, current base, fresh entry ID but `bank:658` again | `DuplicateSource`; likewise two identical sources in one import, reject whole file |
| Remove the gain; omit the carrying reference; enter USD `"112.001"` | Respectively `Unbalanced`, `MissingBasis`, `InvalidAmount` |
| Close February first at T1; import a January invoice at T2; use T1's `previous` after T2 | `CloseOutOfOrder`; `PeriodClosed`; `PeriodClosed` |
| Undo T3 on its open date | One reversal: cash −$112, AR +€100/+$110, gain −$2; February net profit $0; duplicate → `AlreadyReversed` |
| `revertTo(T1)` from T3; reconnect from T1 | Reject whole revert, including the otherwise legal receipt inverse; catch-up yields T2 then T3 or typed reload |
| December profit $40, no other earnings, January profit $10 in a fresh calendar-year book | At Jan 31 prior earnings $40, year profit $10, equity $50, no second credit |

Separate USD check: fund $500 cash against capital; cash sale $80; split cash expense $12 travel +
$8 supplies; cash sales refund $5. Cash = $555, income = $75, expenses = $20, profit = $55. Correct
the split by reversing $20 and replacing it with $12 + $6: cash and equity = $557, profit = $57.
Invalid replacement → neither half posts. Do not combine this example with the FX book.

## Interchange and Sheet

- **Canonical CSV in/out:** UTF-8, header, one ordered row per posting grouped by source entry ID.
  Fields: `source,line,date,accountCode,side,currency,units,booked,rateN,rateD,rateSource,rateDate,carryingSource,carryingLine,kind,memo`.
  Empty optional fields mean absent. Preserve exact decimals, stable source links and quoted text.
  Preview mappings, row errors and duplicates. One bounded file = one approved atomic batch; never
  bypass close. A fresh mapped chart must reproduce postings and statements, not receipts or seals.
- **Beancount out only:** deterministic opens, mapped paths, functional postings, original units, rates,
  basis and IDs as metadata. No transfer of native inventory semantics, locks or approvals. Independently
  check actual exports later; the reference input here is not an exporter.
- **QBO US general journal CSV out only:** mapped home-currency entries; journal number and date, account
  path, description, debit/credit columns and required party names. Block missing mappings/parties and FX
  (including this example). No `.qbo` bank feed or OAuth. No compatibility claim before reconciling a
  sample import in an eligible test company.
- **Sheet actuals:** CanvasView pins book, tx, report digest, period and stable account-to-range mapping.
  Preview a separately keyed Sheet write at **Sheet's** base, designated actuals only. Preserve exact
  decimal source data; flag numeric conversions losing minor units. Never overwrite forecast formulas.
  Reconcile the written range and record the Sheet tx. On conflict re-preview that step; on uncertain
  delivery retry that key unchanged. Never repost Ledger. No cross-object atomicity or writeback.
