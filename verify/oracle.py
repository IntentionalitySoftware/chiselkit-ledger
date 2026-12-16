"""Qualify two external CLIs against hand-written functional-currency facts."""

import csv
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory


BIN = Path(sys.argv[1]).resolve()
DATA = Path(__file__).resolve().parents[1] / "oracle"
FACTS = DATA / "facts.bean"
QUERY = (DATA / "totals.bql").read_text().strip()
EXPECTED = list(csv.reader((DATA / "expected.csv").read_text().splitlines()))


def run(tool, *args):
    result = subprocess.run([BIN / tool, *args], capture_output=True, text=True, check=True)
    if result.stderr:
        raise SystemExit(result.stderr)
    return result.stdout.strip()


def compare(path):
    run("bean-check", path)
    output = run("bean-query", "-f", "csv", path, QUERY)
    rows = list(csv.reader(output.splitlines(), skipinitialspace=True))
    if [r[:3] for r in rows] != [r[:3] for r in EXPECTED]:
        raise SystemExit(f"Unexpected keys or order: {rows}")
    return [(want, got) for want, got in zip(EXPECTED, rows, strict=True) if want != got]


version = run("bean-query", "--version")
if version != "beanquery 0.2.0, beancount 3.2.3" or run("bean-check", "--version") != "Beancount 3.2.3":
    raise SystemExit(f"Unexpected oracle version: {version}")
if errors := compare(FACTS):
    raise SystemExit(f"Expected vs observed: {errors}")
print(f"{version}: all {len(EXPECTED)-1} date/account/currency rows match")

with TemporaryDirectory() as temp:
    wrong = Path(temp) / "balanced.bean"
    wrong.write_text(FACTS.read_text().replace("112.00 USD", "112.01 USD").replace("-2.00 USD", "-2.01 USD"))
    errors = compare(wrong)
    if [(a[1], a[3], b[3]) for a, b in errors] != [
        ("Assets:Cash", "112.00", "112.01"), ("Income:FxGain", "-2.00", "-2.01")
    ]:
        raise SystemExit(f"Balanced penny control failed: {errors}")
    for expected, observed in errors:
        print("Detected:", *expected[:3], "expected", expected[3], "got", observed[3])

    wrong = Path(temp) / "unbalanced.bean"
    wrong.write_text(FACTS.read_text().replace("112.00 USD", "112.01 USD"))
    check = subprocess.run([BIN / "bean-check", wrong], capture_output=True, text=True)
    if not check.returncode or "does not balance" not in check.stderr:
        raise SystemExit(f"Unbalanced penny control failed: {check.stderr}")
    print("Unbalanced cash-only error rejected by bean-check")
