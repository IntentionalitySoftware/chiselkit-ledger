# ChiselKit Ledger · Phase 0

Start with the [review contract](CONTRACT.md), [domain schema](ledger.schema.json) and
[hand-worked review sequence](fixtures/workflow.json). This is a specification and its evidence.
**Stop before Phase 1.** No accounting engine, Brain implementation, host, UI, integration, deployment
or CI workflow is included or authorized.

## Reproduce on the Mac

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
