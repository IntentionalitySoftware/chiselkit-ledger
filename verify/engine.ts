import { report } from "../src/index.ts";
import type { Applied, Edit, Ledger } from "../src/index.ts";
import { seeded, SEEDS } from "../tests/seeded.ts";
import { steps, value, workflow } from "../tests/support.ts";

const book = (name: string, before: Ledger, applied: { edits: readonly unknown[]; actor: string; applied: Applied }[]) => {
  const { ledger } = applied.at(-1)!.applied;
  const periods = new Set([...ledger.records.map(({ entry }) => entry.date.slice(0, 7)), "2026-12"]);
  return {
    name,
    book: before.book,
    steps: applied.map(({ edits, actor, applied: { change } }) => ({ edits, actor, change })),
    records: ledger.records,
    seals: ledger.closes.map(({ seal }) => seal),
    reports: [...periods].sort().map((period) => value(report(ledger, period))),
  };
};

const { t0, t1, t2, t3 } = workflow();
const example = book("workflow", t0, [t1, t2, t3].map((applied, i) => ({ edits: [steps[i]!.edit], actor: steps[i]!.actor, applied })));
const generated = SEEDS.map((seed) => {
  const run = [...seeded(seed)];
  const actor = (edits: readonly unknown[]) => ((edits[0] as Edit).op === "closePeriod" ? "manager:pat" : "editor:ann");
  return book(`seed-${seed}`, run[0]!.before, run.map(({ edits, applied }) => ({ edits, actor: actor(edits), applied })));
});
process.stdout.write(JSON.stringify([example, ...generated]));
