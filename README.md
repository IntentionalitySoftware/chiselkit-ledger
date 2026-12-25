# ChiselKit Ledger

**A specification, with hand-checked evidence, for double-entry books that AI agents can help keep
without being able to quietly rewrite them.**

> **Status: Phase 0.** This repository holds a review contract, a JSON Schema and verified example
> fixtures. There is **no accounting engine yet**: nothing to install, no API, no UI, no integration,
> no deployment and no CI workflow. Phase 1 has not started.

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
in-place edit of January. The [contract](CONTRACT.md) spells out those rules; the fixtures pin the
exact answers above so a future engine can be held to them.

## What is here today

| File | What it is |
| --- | --- |
| [CONTRACT.md](CONTRACT.md) | The Phase 0 review contract: Ledger/Brain/host boundary, entries and money, review and correction, statements and close, acceptance cards, interchange with Sheet, Beancount and QuickBooks Online CSV. |
| [ledger.schema.json](ledger.schema.json) | JSON Schema 2020-12. The root is one resolved domain edit; `$defs` freeze the book, line, report, seal and domain-change shapes. Not an RPC or Brain interface. |
| [fixtures/workflow.json](fixtures/workflow.json) | The three reviewed steps above (T1 invoice, T2 close, T3 receipt) with their exact changes. |
| [fixtures/](fixtures/) | The [book](fixtures/book.json), [January](fixtures/january.json) and [February](fixtures/february.json) statements, the January [seal](fixtures/seal.json) and [rounding vectors](fixtures/rounding.csv). |
| [verify/fixtures.py](verify/fixtures.py) | Checks the static examples against the schema and independent integer arithmetic. It does not run transactions. |
| [verify/oracle.py](verify/oracle.py) and [oracle/](oracle/) | Compares hand-written [facts](oracle/facts.bean) with [expected totals](oracle/expected.csv) using Beancount and Beanquery as external programs only. |
| [LICENSES.md](LICENSES.md) | Dependency and reference inventory, including the license evidence for every pinned verification wheel. |

## Reproduce the checks on the Mac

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
```

The wheel pins in `verify/*.lock` are for macOS on Apple silicon. On other platforms the
hash-locked install is expected to refuse different wheels; do not edit the pins to make it pass.
The `shasum -a 256 -c verify/inputs.sha256` input hash check works anywhere `shasum` is available.

A passing run prints six passing fixture tests, then
`beanquery 0.2.0, beancount 3.2.3: all 5 date/account/currency rows match`, the two detected
balanced-penny mismatches and the rejected unbalanced entry.

## Evidence and limits

Local qualification on Apple silicon, 2026-12-15 (Chicago):

| Check | Observed |
| --- | --- |
| Draft 2020-12 and examples | Six test groups passed: schema/shape, malformed controls, six exact fractional rounding vectors, posting cross-check, review/seal links and hand-statement/diff identities. Mutating January profit by a cent changed the seal. |
| Independent overlap | Beancount 3.2.3 accepted [hand-authored facts](oracle/facts.bean). Beanquery 0.2.0 returned all five [expected rows](oracle/expected.csv) in [query](oracle/totals.bql) order by date/account/currency. Account paths match [the book](fixtures/book.json); signed USD is debit positive. |
| Balanced wrong answer | The checker accepted a temporary $112.01 receipt and $2.01 gain as balanced. Comparison reported **both** cash `112.00 → 112.01` and gain `-2.00 → -2.01`. The test requires those exact mismatches; an unrelated failure cannot pass it. |
| Unbalanced control | With only the cash changed, `bean-check` rejected the entry as not balancing. |

**Deviation register:** No unexplained differences on the five overlapping rows. External tools check
functional postings only. Original units and rate metadata, policy, approvals, close, receipt recovery
and report reconstruction are not certified by that comparison. `fixtures.py` checks static answers
and independent arithmetic, not transactions. The behavioral cards in the contract remain future
acceptance criteria, including retry, rollback, access, replay, paging and catch-up. CSV round trip,
actual exporter parity, QBO import and Sheet reconciliation have not run. No compatibility claim.

Hashes cover contract, schema, inventory, mappings, oracle input, query, exact answers and wheel pins.
Never regenerate answers from program output or refresh hashes automatically. Investigate differences,
record the reason here, hand-review any changed answers, then update only the reviewed pins.

Specification references, by SHA-256: ChiselKit Standard (approved 2026-12-15)
`8d8cbc8063ab46ac04c5dee1263a829400bb7c33bbd726da92257a413f80d44f`;
Ledger v1 gameplan `9b799183440c2a3fbea99860b0ef27c4195f2cc54fa6d636a95bd854503fe2c7`.
The Standard governs the Brain/host split.

## License and attribution

This repository contains original specification, examples and verification work; no
open-source grant is made for it. Beancount and Beanquery (GPL) run only as external command-line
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
