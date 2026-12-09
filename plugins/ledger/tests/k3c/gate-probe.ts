// K3c-1, the coordinator's probe on a copy of the live data (never the live base; the given copy is copied once more to a
// temporary file, which the readers may touch, and removed): what the period gate would
// say today of every existing expense and issued invoice by its own day, by state and kind; and the lines «отказал бы»
// the copy holds. Prints counts and the first lines; never prints a document's content. Usage:
//   node --disable-warning=ExperimentalWarning tests/k3c/gate-probe.ts <copy.sqlite>
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { periodGate } from "../../src/core/periods/gate.ts";
import { dryLines } from "../../src/adapters/bb/periods/dry.ts";
import { stateSources } from "../../src/adapters/bb/periods/state-sources.ts";

const path = process.argv[2];
if (!path) throw new Error("Укажите путь к копии базы.");
const scratch = mkdtempSync(join(tmpdir(), "k3c-gate-"));
copyFileSync(path, join(scratch, "copy.sqlite"));
const db = new DatabaseSync(join(scratch, "copy.sqlite")) as any;
const sources = stateSources(db);
const has = (table: string) => Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table));
const counts = new Map<string, number>();
const add = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
if (has("ledger_expenses")) {
  for (const row of db.prepare("SELECT json_extract(details, '$.date') AS day FROM ledger_expenses").all()) {
    if (typeof row.day === "string") add(`expense.edit ${periodGate(sources, row.day, "expense.edit").state} ${periodGate(sources, row.day, "expense.edit").kind}`);
  }
}
if (has("ledger_invoices")) {
  for (const row of db.prepare("SELECT json_extract(body, '$.fields.issuedOn') AS day FROM ledger_invoices WHERE state = 'issued'").all()) {
    if (typeof row.day === "string") add(`invoice.issue ${periodGate(sources, row.day, "invoice.issue").state} ${periodGate(sources, row.day, "invoice.issue").kind}`);
  }
}
console.log("Закрытые кварталы без подачи:", JSON.stringify(sources.quarterCloses));
for (const [key, count] of [...counts].sort()) console.log(key, count);
const lines = dryLines(db);
console.log("Строк «отказал бы» в копии:", lines.length);
for (const line of lines.slice(0, 20)) console.log(line.day, line.action, line.kind, line.period, line.path);
db.close();
rmSync(scratch, { recursive: true, force: true });
