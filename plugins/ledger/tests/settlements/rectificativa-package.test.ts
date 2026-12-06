// Review 6 of the K1 audit, 3: a Ledger document a filed 303 did not hold goes to that period's rectificativa — in the
// package of the quarter it shows in, it is no ordinary line: it carries the period it amends, the package lists it on a
// sheet of its own «Rectificativas» with its base and quota and asks the gestoría about it. Synthetic data: an invoice of an
// operation of November issued on 10.01.2027, then the filing of 303 IV recorded without it (as an earlier version let).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildQuarterPackage } from "../../src/adapters/bb/export/package.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { openFiledPeriods } from "../../src/adapters/bb/spain-tax/filed-periods.ts";
import { settlementStand } from "./fixture.ts";
import { port } from "./filing.ts";

test("проверка 6, 3: DEAL/2027/1 (операция 30.11.2026) вне записанной 303 IV — в пакете I с пометкой «rectificativa за 4T 2026», отдельным листом, сверка сходится", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.issue("2026-12-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await stand.travel("2027-01-10");
  const preview = await stand.call("spainTax.previewFiling", { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-09" });
  const fourth = await stand.call("spainTax.quarter", { year: 2026, quarter: 4 });
  await stand.issue("2027-01-10", [{ description: "Консультации", minor: "25000", vat: "domestic" }], { operationOn: "2026-11-30" });
  openFiledPeriods(stand.bb.storage.database() as unknown as ImportDatabase).add({ model: "303", year: 2026, quarter: 4, at: "2027-01-09T10:00:00.000Z",
    reason: "declaration", value: fourth, filedOn: "2027-01-09", documents: preview.included.map((row: any) => row.key) });
  const pack = [...port(stand).readIssued({ projectId: "proj", from: "2027-01-01", until: "2027-04-01" })];
  assert.deepEqual(pack.map(row => [row.number, row.operationOn, row.taxableBaseMinor, row.vatMinor, row.amends, row.note]), [["DEAL/2027/1", "2027-01-01", "25000", "5250",
    { model: "303", year: 2026, quarter: 4 }, "Se declara en la autoliquidación rectificativa del 4T 2026, no en este trimestre: base 250,00 €, cuota 52,50 €."]]);
  assert.equal(port(stand).check!({ projectId: "proj", from: "2027-01-01", until: "2027-04-01" }), null);
  // The workbook: «Ingresos» without it, «Rectificativas» with it.
  const { xlsx } = buildQuarterPackage({ id: "00000000-0000-4000-8000-000000000001", projectId: "proj", taxpayerId: "biz", year: 2027, quarter: 1, accounts: [],
    questions: [] } as never, { invoices: pack.map(row => ({ ...row, originals: [] })), expenses: [], originals: new Map(), tax: [], confirmed: [], unmatched: [],
    classified: [] } as never, 1, "2027-01-10T10:00:00.000Z");
  const directory = mkdtempSync(join(tmpdir(), "ledger-rect-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "book.xlsx"), xlsx);
  const read = (entry: string) => execFileSync("unzip", ["-p", join(directory, "book.xlsx"), entry], { encoding: "utf8" });
  const sheets = [...read("xl/workbook.xml").matchAll(/<sheet name="([^"]+)"/gu)].map(([, name]) => name);
  assert.ok(sheets.includes("Rectificativas"), sheets.join(", "));
  const index = sheets.indexOf("Rectificativas") + 1;
  assert.match(read(`xl/worksheets/sheet${index}.xml`), /4T 2026.*DEAL\/2027\/1/su);
  assert.doesNotMatch(read("xl/worksheets/sheet1.xml"), /DEAL\/2027\/1/u);
});
