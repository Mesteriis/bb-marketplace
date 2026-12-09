import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import type { SupplierView, VatQuarterView } from "../../src/core/spain-tax/contract.ts";
import { setup } from "../server/fixture.ts";

// Captured with the snapshot code of be66eb42 from a synthetic profile: a business BBVA account (EUR) with a cloud
// debit marked autónomo (200,00 €, «SYNTHCLOUD INC») and a personal café. No «Налоги Испании» tables.
const oldSnapshot = readFileSync(new URL("./fixtures/snapshot-be66eb42.json", import.meta.url));

async function profile(t: TestContext) {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T = unknown>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  const storage = bb.storage.database();
  const db = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  return { call, db };
}

test("копии: снимок be66eb42 восстанавливается без решений; поставщик снова не классифицирован", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const target = await profile(t);
  const snapshot = decode(oldSnapshot);
  const counts = preview(target.db, snapshot);
  assert.deepEqual([counts.ledger_bank_operations, counts.ledger_spain_tax_suppliers, counts.ledger_tax_residence], [2, 0, 0]);
  await restore(target.db, snapshot);
  const { rows } = await target.call<{ rows: SupplierView[] }>("spainTax.suppliers", { year: 2026 });
  assert.deepEqual(rows.map(row => [row.key, row.totalMinor, row.decision]), [["synthcloud", "20000", null]]);
});

test("копии: новый снимок с решениями восстанавливается; испорченное решение отклоняется проверкой", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const source = await profile(t);
  await restore(source.db, decode(oldSnapshot));
  await source.call("spainTax.classify", { key: "synthcloud", place: "non_eu", country: "US", vatNumber: null });
  source.db.prepare("INSERT INTO ledger_tax_residence (year, body, at) VALUES (?, ?, ?)").run(2026,
    JSON.stringify({ year: 2026, country: "ES", source: "Синтетика", review: "needs_review", includeForeign: true }), "2026-12-03T10:00:00Z");
  const bytes = capture(source.db, "2026-12-03T12:00:00.000Z", 10_000_000);

  const target = await profile(t);
  const snapshot = decode(bytes);
  const counts = preview(target.db, snapshot);
  assert.deepEqual([counts.ledger_spain_tax_suppliers, counts.ledger_spain_tax_journal, counts.ledger_tax_residence], [1, 1, 1]);
  await restore(target.db, snapshot);
  const view = await target.call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(view.rows.map(row => [row.treatment, row.outputMinor, row.deductibleMinor]), [["isp", "4200", "4200"]]);
  assert.deepEqual(view.residence, { country: "ES", source: "Синтетика" });
  // The one-country record of 4373601e/709cad18 is migrated on restore into the record by country; its «справочно»
  // (includeForeign: true) does not become «Учитывать в расчётах».
  const migrated = target.db.prepare("SELECT body FROM ledger_tax_residence WHERE year=2026").get();
  assert.deepEqual(JSON.parse(String(migrated?.body)), { year: 2026, es: { status: "resident" }, ru: { status: "nonresident", daysInRussia: null },
    source: "Синтетика", review: "needs_review", includeForeign: false, foreignCredit: null });

  target.db.exec("UPDATE ledger_spain_tax_suppliers SET body=json_set(body, '$.country', 'DE')");
  assert.throws(() => capture(target.db, "2026-12-03T12:00:00.000Z", 10_000_000), /целостность/u);
});

// Captured with the snapshot code of af0c7694 from a synthetic profile: a business BBVA account (EUR), a Hong Kong seller's
// invoice of 30,00 € linked to its debit and the owner's regime 4 under its old name `non_eu_reverse`. No «IRPF» tables.
const af0c7694 = readFileSync(new URL("./fixtures/snapshot-af0c7694.json", import.meta.url));

test("копии af0c7694: восстанавливаются без таблиц IRPF; режим 4 со старым именем читается как foreign_reverse, ISP 12/13", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T10:00:00Z") });
  const target = await profile(t);
  const snapshot = decode(af0c7694);
  const counts = preview(target.db, snapshot);
  assert.deepEqual([counts.ledger_spain_tax_invoices, counts.ledger_irpf_assets, counts.ledger_irpf_years], [1, 0, 0]);
  await restore(target.db, snapshot);
  const stored = target.db.prepare("SELECT json_extract(body, '$.regime') AS regime FROM ledger_spain_tax_invoices").get();
  assert.equal(stored?.regime, "foreign_reverse");
  const view = await target.call<VatQuarterView>("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(view.rows.map(row => [row.id, row.treatment, row.basis, row.boxes]), [["inv-hk", "isp", "invoice", ["12", "13", "28", "29"]]]);
  assert.equal(view.form349.needed, false);
  const deductions = await target.call<{ rows: { id: string; irpfMinor: string | null }[] }>("irpf.deductions", { year: 2026 });
  assert.deepEqual(deductions.rows.map(row => [row.id, row.irpfMinor]), [["inv-hk", "3000"]]);
});

test("копии IRPF: основное средство и решения года входят в снимок и восстанавливаются; испорченное отклоняется", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T10:00:00Z") });
  const source = await profile(t);
  await restore(source.db, decode(af0c7694));
  const saved = await source.call<{ asset: { id: string } }>("irpf.saveAsset", { id: null, title: "Монитор (синтетика)", group: "information",
    inServiceOn: "2026-10-05", isNew: true, source: null, costMinor: "45000" });
  await source.call("irpf.saveSettings", { year: 2027, advanceRatePercent: 19, withholdingMinor: "0", foreign: null, review: "needs_review" });
  const bytes = capture(source.db, "2026-12-04T12:00:00.000Z", 10_000_000);

  const target = await profile(t);
  const snapshot = decode(bytes);
  assert.deepEqual([preview(target.db, snapshot).ledger_irpf_assets, preview(target.db, snapshot).ledger_irpf_years], [1, 1]);
  await restore(target.db, snapshot);
  const view = await target.call<{ depreciation: { asset: { id: string }; yearMinor: string }[] }>("irpf.deductions", { year: 2026 });
  // 450 × 26 % × 88/365 = 28,21
  assert.deepEqual(view.depreciation.map(row => [row.asset.id, row.yearMinor]), [[saved.asset.id, "2821"]]);
  assert.equal((await target.call<{ advanceRatePercent: number | null }>("irpf.settings", { year: 2027 })).advanceRatePercent, 19);

  target.db.exec("UPDATE ledger_irpf_assets SET body=json_set(body, '$.group', 'spaceship')");
  assert.throws(() => capture(target.db, "2026-12-04T12:00:00.000Z", 10_000_000), /целостность/u);
});

// Captured with the snapshot code of 56170d9f from a synthetic profile: two manual assets of October 2026 (250 € and
// 450 €) and the 2027 advance rate. No escaso valor versions table.
const at56170d9f = readFileSync(new URL("./fixtures/snapshot-56170d9f.json", import.meta.url));

test("копии 56170d9f: восстанавливаются без версий порога — действует закон 300 €; новая копия — с версией владельца", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T10:00:00Z") });
  const target = await profile(t);
  const snapshot = decode(at56170d9f);
  const counts = preview(target.db, snapshot);
  assert.deepEqual([counts.ledger_irpf_assets, counts.ledger_irpf_years, counts.ledger_irpf_low_value_rules], [2, 1, 0]);
  await restore(target.db, snapshot);
  type Methods = { depreciation: { asset: { id: string }; method: string }[] };
  const methods = async (db: typeof target) => (await db.call<Methods>("irpf.deductions", { year: 2026 })).depreciation.map(row => [row.asset.id, row.method]);
  assert.deepEqual(await methods(target), [["a-mouse", "free"], ["a-screen", "table"]]);
  const rule = { scope: "date", from: "2026-10-01", until: null, appliedFrom: null, priority: 1, priorityBasis: "Синтетика",
    sphere: { groups: null, condition: "new" }, unitLimitMinor: "60000", annualCapMinor: "2500000", source: "Синтетика", setBy: "owner" };
  await target.call("irpf.saveRule", rule);
  assert.deepEqual(await methods(target), [["a-mouse", "free"], ["a-screen", "free"]]);
  const bytes = capture(target.db, "2026-12-04T12:00:00.000Z", 10_000_000);

  const copy = await profile(t);
  const next = decode(bytes);
  assert.equal(preview(copy.db, next).ledger_irpf_low_value_rules, 1);
  await restore(copy.db, next);
  assert.deepEqual(await methods(copy), [["a-mouse", "free"], ["a-screen", "free"]]);
  copy.db.exec("UPDATE ledger_irpf_low_value_rules SET body=json_set(body, '$.setBy', 'law')");
  assert.throws(() => capture(copy.db, "2026-12-04T12:00:00.000Z", 10_000_000), /целостность/u);
});

test("копии резидентства нового формата: страны, дни в России и выключатель переживают копию", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T10:00:00Z") });
  const source = await profile(t);
  await restore(source.db, decode(af0c7694));
  await source.call("irpf.saveResidence", { year: 2026, es: { status: "resident" }, ru: { status: "nonresident", daysInRussia: 40 },
    source: "Синтетика нового формата", review: "needs_review", includeForeign: true, foreignCredit: "none" });
  const bytes = capture(source.db, "2026-12-04T12:00:00.000Z", 10_000_000);

  const target = await profile(t);
  await restore(target.db, decode(bytes));
  const { rows } = await target.call<{ rows: { year: number; ru: { daysInRussia: number | null }; includeForeign: boolean;
    foreignCredit: string | null; stored: boolean }[] }>("irpf.residence");
  const row = rows.find(item => item.year === 2026);
  assert.deepEqual([row?.ru.daysInRussia, row?.includeForeign, row?.foreignCredit, row?.stored], [40, true, "none", true]);
});
