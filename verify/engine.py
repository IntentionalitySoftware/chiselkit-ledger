"""Check real engine output against the locked schema, separate arithmetic and external CLIs.

Usage: engine.py ENGINE_OUTPUT.json CLI_BIN. Everything expected here is derived from the edits, never
from the engine's own records or totals. The Beancount text is a throwaway test rendering, not an exporter.
"""

import csv
import hashlib
import json
import subprocess
import sys
from calendar import monthrange
from collections import defaultdict
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory

import jsonschema_rs as schema


ROOT = Path(__file__).resolve().parents[1]
DOMAIN = json.loads((ROOT / "ledger.schema.json").read_text())
QUERY = (ROOT / "oracle/totals.bql").read_text().strip()
BOOKS = json.loads(Path(sys.argv[1]).read_text())
BIN = Path(sys.argv[2]).resolve()


def valid(name, data):
    schema.Draft202012Validator({**DOMAIN, "$ref": f"#/$defs/{name}"}, validate_formats=True).validate(data)


def digest(data):
    text = json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(text.encode()).hexdigest()


def same(want, got, label):
    if want != got:
        raise SystemExit(f"{label}\nexpected {json.dumps(want)}\nobserved {json.dumps(got)}")


def show(value, scale):
    scaled = value * 10**scale
    assert scaled.denominator == 1
    digits = str(abs(scaled.numerator)).rjust(scale + 1, "0")
    text = f"{digits[:-scale]}.{digits[-scale:]}" if scale else digits
    return ("-" if scaled < 0 else "") + text


def net(line, field):
    return Fraction(line[field]) * (1 if line["side"] == "D" else -1)


def entries_of(edit, posted):
    """Records an edit must append, as (entry, links)."""
    if edit["op"] == "post":
        return [(edit["entry"], {})]
    if edit["op"] == "reverse":
        name = "reversal:" + edit["target"]
        lines = [{**l, "side": "C" if l["side"] == "D" else "D"} for l in posted[edit["target"]]["lines"]]
        entry = dict(id=name, source=name, date=edit["date"], memo=edit["reason"], lines=lines)
        return [(entry, {"reverses": edit["target"]})]
    if edit["op"] == "correct":
        return entries_of(edit["reverse"], posted) + [(edit["replacement"], {"replaces": edit["reverse"]["target"]})]
    return []


def statement(book, entries, period):
    scales, functional = book["scales"], book["scales"][book["functional"]]
    kinds = {a["id"]: a["type"] for a in book["accounts"]}
    year, month = map(int, period.split("-"))
    start = f"{year if month >= book['fiscalStartMonth'] else year - 1:04}-{book['fiscalStartMonth']:02}"
    rows = defaultdict(lambda: {f: [Fraction(0)] * 3 for f in ("units", "booked")})
    held, earned = defaultdict(Fraction), defaultdict(Fraction)
    for entry in entries:
        when = entry["date"][:7]
        if when > period:
            continue
        for line in entry["lines"]:
            for field in "units", "booked":
                column = 0 if when < period else 1 if line["side"] == "D" else 2
                rows[line["account"], line["currency"]][field][column] += (
                    net(line, field) if column == 0 else Fraction(line[field]))
            kind = kinds[line["account"]]
            held[kind] += net(line, "booked")
            if kind in ("income", "expense"):
                earned["prior" if when < start else "year"] -= net(line, "booked")
                if when == period:
                    earned[kind] += net(line, "booked")
    trial = []
    for (account, currency), row in sorted(rows.items(), key=lambda r: tuple(k.encode() for k in r[0])):
        if any(v for field in row.values() for v in field):
            columns = {f: [*v, v[0] + v[1] - v[2]] for f, v in row.items()}
            trial.append(dict(account=account, currency=currency,
                              units=[show(v, scales[currency]) for v in columns["units"]],
                              booked=[show(v, functional) for v in columns["booked"]]))
    amounts = dict(income=-earned["income"], expense=earned["expense"], profit=-earned["income"] - earned["expense"],
                   assets=held["asset"], liabilities=-held["liability"], capital=-held["equity"],
                   priorEarnings=earned["prior"], yearProfit=earned["year"],
                   equity=-held["equity"] + earned["prior"] + earned["year"])
    assert amounts["assets"] == amounts["liabilities"] + amounts["equity"]
    return dict(period=period, trial=trial, **{k: show(v, functional) for k, v in amounts.items()})


def change_of(book, before, new, closed_now, closed):
    scales, functional = book["scales"], book["scales"][book["functional"]]
    kinds = {a["id"]: a["type"] for a in book["accounts"]}
    lines = [l for e in new for l in e["lines"]]
    keys = sorted({(l["account"], l["currency"]) for l in lines}, key=lambda r: tuple(k.encode() for k in r))

    def balance(entries, key):
        found = [l for e in entries for l in e["lines"] if (l["account"], l["currency"]) == key]
        return dict(units=show(sum((net(l, "units") for l in found), Fraction(0)), scales[key[1]]),
                    booked=show(sum((net(l, "booked") for l in found), Fraction(0)), functional))

    months = {e["date"][:7] for e in new} | set(closed_now)
    return dict(
        entries=sorted((e["id"] for e in new), key=str.encode),
        accounts=sorted({a for a, _ in keys}, key=str.encode),
        movements=[dict(account=k[0], currency=k[1], before=balance(before, k), after=balance(before + new, k))
                   for k in keys],
        periods={m: "closed" if m in closed else "open" for m in months},
        profitImpact={m: show(-sum((net(l, "booked") for e in new if e["date"][:7] == m for l in e["lines"]
                                    if kinds[l["account"]] in ("income", "expense")), Fraction(0)), functional)
                      for m in months})


def check_engine(run):
    book, entries, records, closed, seals = run["book"], [], [], set(), []
    valid("book", book)
    for step in run["steps"]:
        new, closing = [], []
        for edit in step["edits"]:
            valid("edit", edit)
            for entry, links in entries_of(edit, {e["id"]: e for e in entries + new}):
                valid("entry", entry)
                for line in entry["lines"]:
                    if rate := line.get("rate"):
                        exact = Fraction(line["units"]) * Fraction(int(rate["n"]), int(rate["d"])) * 100
                        same(show(Fraction(round(exact), 100), 2), line["booked"], f"{run['name']} rounding")
                new.append(entry)
                records.append({"entry": entry, **links})
            if edit["op"] == "closePeriod":
                period = edit["period"]
                closing.append(period)
                closed.add(period)
                last = monthrange(*map(int, period.split("-")))[1]
                seals.append(dict(period=period, cutoff=f"{period}-{last}", actor=step["actor"], policy="ledger-v1",
                                  reportVersion="monthly-v1", chart=digest(book),
                                  statements=digest(statement(book, entries + new, period))))
        change = dict(step["change"])
        valid("change", change)
        previous = change.pop("previous", None)
        same(change_of(book, entries, new, closing, closed), change, f"{run['name']} change")
        same(not closing, previous is not None, f"{run['name']} inverse presence")
        if previous:
            known = {e["id"]: e for e in entries + new}
            undone = [e for edit in previous for e, _ in entries_of(edit, known)]
            for row in change_of(book, entries + new, undone, [], set())["movements"]:
                original = next(m for m in change["movements"]
                                if (m["account"], m["currency"]) == (row["account"], row["currency"]))
                same(original["before"], row["after"], f"{run['name']} inverse")
        entries += new
    same(records, run["records"], f"{run['name']} records")
    same(seals, run["seals"], f"{run['name']} seals")
    for seal in run["seals"]:
        valid("seal", seal)
    for report in run["reports"]:
        valid("report", report)
        same(statement(book, entries, report["period"]), report, f"{run['name']} {report['period']}")


def cli(tool, *args):
    result = subprocess.run([BIN / tool, *args], capture_output=True, text=True, check=True)
    if result.stderr:
        raise SystemExit(result.stderr)
    return result.stdout.strip()


def render(run):
    paths = {a["id"]: a["path"] for a in run["book"]["accounts"]}
    text = ['option "operating_currency" "USD"']
    text += [f"2026-01-01 open {path} USD" for path in paths.values()]
    for record in run["records"]:
        entry = record["entry"]
        text.append(f'{entry["date"]} * "{entry["id"]}"')
        text += [f'  {paths[l["account"]]}  {"-" if l["side"] == "C" else ""}{l["booked"]} USD' for l in entry["lines"]]
    return "\n".join(text) + "\n"


def totals(text, folder):
    path = Path(folder) / "engine.bean"
    path.write_text(text)
    cli("bean-check", path)
    return list(csv.reader(cli("bean-query", "-f", "csv", path, QUERY).splitlines(), skipinitialspace=True))


def mismatches(run, rows):
    """Closing balances per report and account that differ between the external CLI and the engine."""
    found = []
    for report in run["reports"]:
        external, engine = defaultdict(Fraction), defaultdict(Fraction)
        for date, account, _, amount in rows[1:]:
            if date[:7] <= report["period"]:
                external[account] += Fraction(amount)
        paths = {a["id"]: a["path"] for a in run["book"]["accounts"]}
        for row in report["trial"]:
            engine[paths[row["account"]]] += Fraction(row["booked"][3])
        found += [(report["period"], a) for a in sorted(paths.values()) if external[a] != engine[a]]
    return found


same("beanquery 0.2.0, beancount 3.2.3", cli("bean-query", "--version"), "oracle version")
for run in BOOKS:
    check_engine(run)
print(f"{len(BOOKS)} books, {sum(len(r['records']) for r in BOOKS)} entries, "
      f"{sum(len(r['seals']) for r in BOOKS)} seals: schema, records, changes, inverses, statements and digests match")

with TemporaryDirectory() as temp:
    for run in BOOKS:
        rows = totals(render(run), temp)
        if run["name"] == "workflow":
            same(list(csv.reader((ROOT / "oracle/expected.csv").read_text().splitlines())), rows, "oracle rows")
        same([], mismatches(run, rows), f"{run['name']} external balances")
    print(f"Beancount and Beanquery agree with every account closing balance in {len(BOOKS)} engine books")
    wrong = render(BOOKS[0]).replace("112.00 USD", "112.01 USD").replace("-2.00 USD", "-2.01 USD")
    found = mismatches(BOOKS[0], totals(wrong, temp))
    same([("2026-02", "Assets:Cash"), ("2026-02", "Income:FxGain")], found[:2], "balanced penny control")
    print("Detected: a balanced one-cent change in cash and gain")
