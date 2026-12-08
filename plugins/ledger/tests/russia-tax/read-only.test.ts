// Small slice 10, review 1, finding 2: reading the Russian income writes nothing and asks the bank nothing — on a profile
// with payslips whose days have no stored rate (the reads reach the rates), and after the rates are stored. Every table is
// byte-equal before and after the reads. Small slice 11: the base is taken before the first read of the rates — nothing
// warms the reads, so a write on the first read shows; and a base without the rates' tables stays without them. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { payslipPdf } from "../payroll/payslip-fixture.ts";
import { setup } from "../server/fixture.ts";
import { cbrEurTablesDdl } from "../../src/adapters/bb/russia-tax/cbr-store.ts";
import { cbrXml } from "./cbr-bank.ts";

type Db = { prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[] }; exec(sql: string): void };
const snapshot = (db: Db) => Object.fromEntries(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()
  .map(row => String(row.name)).map(name => [name, JSON.stringify(db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all())]));
const nb = " ";
const payslip = (month: number) => {
  const names = ["ЯНВАРЬ", "ФЕВРАЛЬ"];
  const short = ["янв.", "февр."];
  return [`РАСЧЕТНЫЙ ЛИСТОК ЗА ${names[month - 1]} 2026`, `Начислено: 300${nb}000,00 Удержано: 41${nb}000,00`,
    `Оплата по окладу ${short[month - 1]} 2026 300 000,00 НДФЛ ${short[month - 1]} 2026 41${nb}000,00`,
    `К выплате: 259${nb}000,00 Выплачено: 259${nb}000,00`, `Зарплата за месяц (Банк, вед. № ${month} от 05.0${month + 1}.26) ${short[month - 1]} 2026 259 000,00`];
};

test("чтения России и модели 100 ничего не пишут и в сеть не ходят — без курсов и с курсами", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-08T10:00:00Z") });
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    urls.push(String(url));
    return new Response(cbrXml(/date_req=(\d{2})\/(\d{2})\/(\d{4})/u.exec(String(url))!.slice(1).join(".")), { status: 200 });
  });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, value: object = {}) => rpc(method, { ...value, token });
  for (const row of [
    { kind: "business", id: "business", name: "Учебная организация" },
    { kind: "client", id: "client", businessId: "business", name: "Учебный работодатель" },
    { kind: "contract", id: "employment", clientId: "client", reference: "T-1" },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "client", contractId: "employment", contour: "employment", currency: "RUB", accountId: "employment-account" });
  for (const month of [1, 2]) await call("registry.employment.upload", { clientId: "client", contractId: "employment", id: `slip-${month}`, type: "payslip",
    year: 2026, month, name: "synthetic.pdf", contentType: "application/pdf", contentBase64: Buffer.from(payslipPdf(payslip(month))).toString("base64") });
  const db = bb.storage.database() as unknown as Db;
  // Small slice 12: nothing warms the reads. As after a restored copy the payslips' figures are not kept (the cache is not
  // in backups), and a statement key no write has followed yet stands: a read neither keeps the one nor follows the other.
  db.exec("DELETE FROM ledger_payroll_payslips");
  db.exec("INSERT INTO ledger_bank_operations VALUES ('legacy-pool', 'old', '2026-01-15', '-10000', 'EUR', 'Перевод себе')");
  const reads = async () => {
    const before = snapshot(db);
    const asked = urls.length;
    await call("russiaTax.year", { year: 2026 });
    await call("russiaTax.rates");
    await call("irpf.annual", { year: 2026 });
    await call("russiaTax.year", { year: 2026 });
    await call("accounts.list");
    await call("payroll.view", { clientId: "client", contractId: "employment" });
    const after = snapshot(db);
    assert.deepEqual(Object.keys(after), Object.keys(before), "чтение создало или удалило таблицы");
    for (const name of Object.keys(before)) assert.equal(after[name], before[name], `таблица ${name} изменилась при чтении`);
    assert.equal(urls.length, asked, "чтение ходило в сеть");
  };
  // A base without the rates' tables (a copy made before small slice 10, read before the start's step ran): no read creates them.
  db.exec("DROP TABLE ledger_cbr_eur_rates; DROP TABLE ledger_cbr_eur_runs");
  await reads();
  // The same base with the tables and before any rate came: the payslips' days are missing, no read asks for them.
  db.exec(cbrEurTablesDdl);
  await reads();
  await call("russiaTax.refreshRates");
  await reads();
});
