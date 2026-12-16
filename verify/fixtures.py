"""Cross-check fixed examples. No ledger state, edit execution or report generation."""

import csv
import hashlib
import json
import unittest
from copy import deepcopy
from fractions import Fraction
from pathlib import Path

import jsonschema_rs as schema


ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT / "fixtures"
DOMAIN = json.loads((ROOT / "ledger.schema.json").read_text())


def load(name):
    return json.loads((FIXTURES / f"{name}.json").read_text())


def digest(data):
    canonical = json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode()).hexdigest()


def validator(name):
    return schema.Draft202012Validator(
        {**DOMAIN, "$ref": f"#/$defs/{name}"}, validate_formats=True
    )


class Examples(unittest.TestCase):
    book = load("book")
    invoice, close, payment = load("workflow")
    jan, feb = load("january"), load("february")
    seal = load("seal")

    def test_schema_and_shapes(self):
        schema.meta.validate(DOMAIN)
        validator("book").validate(self.book)
        validator("seal").validate(self.seal)
        for report in self.jan, self.feb:
            validator("report").validate(report)
        for step in self.invoice, self.close, self.payment:
            validator("edit").validate(step["edit"])
            validator("change").validate(step["change"])

    def test_schema_controls(self):
        valid = self.invoice["edit"]
        for bad in [110, 110.1, "1e2", "0110.00", "-1.00", "0.00", "110.0001"]:
            with self.subTest(booked=bad):
                edit = deepcopy(valid)
                edit["entry"]["lines"][0]["booked"] = bad
                self.assertFalse(validator("edit").is_valid(edit))
        for bad in [{"date": "2026-02-30"}, {"lines": valid["entry"]["lines"][:1]},
                    {"source": ""}, {"actor": "editor:fake"}]:
            self.assertFalse(validator("entry").is_valid({**valid["entry"], **bad}))
        rate = valid["entry"]["lines"][0]["rate"]
        self.assertFalse(validator("rate").is_valid({**rate, "d": "0"}))
        self.assertFalse(validator("edit").is_valid({"op": "reopen", "period": "2026-01"}))

    def test_integer_reference(self):
        with (FIXTURES / "rounding.csv").open() as f:
            rows = list(csv.DictReader(f))
        self.assertEqual(len(rows), 6)
        for r in rows:
            with self.subTest(example=r["reason"]):
                scale = self.book["scales"][r["currency"]]
                self.assertEqual(len(r["units"].partition(".")[2]), scale)
                exact_cents = Fraction(r["units"]) * Fraction(int(r["n"]), int(r["d"])) * 100
                self.assertEqual(round(exact_cents), 100 * Fraction(r["usd"]))

    def test_posting_answers(self):
        accounts = {a["id"]: a for a in self.book["accounts"]}
        with (ROOT / "oracle/expected.csv").open() as f:
            signed = list(csv.DictReader(f))
        checked = []
        for step in self.invoice, self.payment:
            entry = step["edit"]["entry"]
            for line in entry["lines"]:
                account = accounts[line["account"]]
                self.assertIn(line["currency"], account["currencies"])
                self.assertRegex(line["units"], r"^\d+\.\d{2}$")
                self.assertRegex(line["booked"], r"^\d+\.\d{2}$")
                if line["currency"] == "EUR":
                    self.assertEqual(line["rate"], {"n": "11", "d": "10", "date": "2026-01-16", "source": "agreed"})
                    self.assertEqual((line["units"], line["booked"]), ("100.00", "110.00"))
                else:
                    self.assertEqual(line["units"], line["booked"])
                    self.assertNotIn("rate", line)
                checked.append(dict(date=entry["date"], account=account["path"], currency="USD",
                                    net=("-" if line["side"] == "C" else "") + line["booked"]))
        self.assertCountEqual(checked, signed)
        _, receivable, gain = self.payment["edit"]["entry"]["lines"]
        self.assertEqual(receivable["carrying"], {"entry": "inv", "line": 1})
        self.assertEqual(gain["kind"], "realizedFx")

    def test_review_and_close_links(self):
        steps = [self.invoice, self.close, self.payment]
        self.assertEqual([(s["base"], s["label"]) for s in steps], [("T0", "T1"), ("T1", "T2"), ("T2", "T3")])
        self.assertEqual(len({s["requestId"] for s in steps}), 3)
        self.assertEqual([s["actor"] for s in steps], ["editor:ann", "manager:pat", "editor:ann"])
        self.assertEqual([s["proposer"] for s in steps], ["agent:jo"] * 3)
        self.assertEqual(self.seal["actor"], self.close["actor"])
        self.assertEqual(self.seal["period"], self.close["edit"]["period"])
        self.assertEqual(self.seal["cutoff"], "2026-01-31")
        self.assertEqual(self.seal["chart"], digest(self.book))
        self.assertEqual(self.seal["statements"], digest(self.jan))
        self.assertNotEqual(self.seal["statements"], digest({**self.jan, "profit": "110.01"}))
        self.assertEqual(self.close["change"], dict(entries=[], accounts=[], movements=[],
                         periods={"2026-01": "closed"}, profitImpact={"2026-01": "0.00"}))
        for step in self.invoice, self.payment:
            entry = step["edit"]["entry"]
            inverse, = step["change"]["previous"]
            self.assertEqual((inverse["op"], inverse["target"], inverse["date"]), ("reverse", entry["id"], entry["date"]))

    def test_report_and_diff_answers(self):
        for report, step in [(self.jan, self.invoice), (self.feb, self.payment)]:
            change = step["change"]
            period = report["period"]
            self.assertEqual(change["profitImpact"], {period: report["profit"]})
            self.assertEqual(change["periods"], {period: "open"})
            self.assertEqual(change["entries"], [step["edit"]["entry"]["id"]])
            rows = {r["account"]: r for r in report["trial"]}
            lines = {l["account"]: l for l in step["edit"]["entry"]["lines"]}
            self.assertEqual(change["accounts"], sorted(lines))
            self.assertEqual([m["account"] for m in change["movements"]], sorted(lines))
            for move in change["movements"]:
                row, line = rows[move["account"]], lines[move["account"]]
                self.assertEqual(move["currency"], line["currency"])
                self.assertEqual(row["currency"], line["currency"])
                for key in ["units", "booked"]:
                    opening, debit, credit, closing = row[key]
                    self.assertEqual((opening, closing), (move["before"][key], move["after"][key]))
                    self.assertEqual((debit, credit), (line[key], "0.00") if line["side"] == "D" else ("0.00", line[key]))
                    self.assertEqual(Fraction(opening) + Fraction(debit) - Fraction(credit), Fraction(closing))
            for index in [0, 3]:
                self.assertEqual(sum(Fraction(r["booked"][index]) for r in rows.values()), 0)
            self.assertEqual(sum(Fraction(r["booked"][1]) for r in rows.values()),
                             sum(Fraction(r["booked"][2]) for r in rows.values()))
            self.assertEqual(Fraction(report["income"]) - Fraction(report["expense"]), Fraction(report["profit"]))
            self.assertEqual(Fraction(report["assets"]), Fraction(report["liabilities"]) + Fraction(report["equity"]))
            self.assertEqual(Fraction(report["equity"]), sum(Fraction(report[k]) for k in ["capital", "priorEarnings", "yearProfit"]))
        self.assertEqual((self.jan["profit"], self.feb["profit"], self.feb["equity"]), ("110.00", "2.00", "112.00"))
        self.assertEqual(self.jan["trial"][0]["booked"][3], self.feb["trial"][0]["booked"][0])
        self.assertEqual(self.feb["trial"][0]["units"][3], "0.00")
        self.assertEqual(self.feb["trial"][0]["booked"][3], "0.00")
        self.assertEqual(self.feb["trial"][1]["booked"][3], "112.00")


if __name__ == "__main__":
    unittest.main(verbosity=2)
