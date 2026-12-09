// Small slice 12 (review of small slice 11, finding 3): the payslips are parsed when they are uploaded and at the start,
// never kept by a read. A read with no kept figures parses the file itself and writes nothing; «Бюджет» reads the
// payslips through the same parse, not the cache straight (the cache is not in backups): the same answers after a
// restored copy and after the cache is wiped. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { payslipPdf } from "../payroll/payslip-fixture.ts";
import plugin from "../../server.ts";
import { setup } from "../server/fixture.ts";

type Db = { prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[]; run(...args: unknown[]): unknown } };
const kept = (db: Db) => db.prepare("SELECT count(*) AS n FROM ledger_payroll_payslips").all()[0]!.n;
const nb = " ";
const payslip = (month: number) => {
  const names = ["ЯНВАРЬ", "ФЕВРАЛЬ"];
  const short = ["янв.", "февр."];
  return [`РАСЧЕТНЫЙ ЛИСТОК ЗА ${names[month - 1]} 2026`, `Начислено: 300${nb}000,00 Удержано: 41${nb}000,00`,
    `Оплата по окладу ${short[month - 1]} 2026 300 000,00 НДФЛ ${short[month - 1]} 2026 41${nb}000,00`,
    `К выплате: 259${nb}000,00 Выплачено: 259${nb}000,00`, `Зарплата за месяц (Банк, вед. № ${month} от 05.0${month + 1}.26) ${short[month - 1]} 2026 259 000,00`];
};
const salary = [{ label: "Зарплата по листкам: среднее к выплате за 01.2026–02.2026", minor: "25900000" }];
type Forecast = { RU: { base: { rows: { month: string; sources: { income: unknown[] } }[] } } };
const income = (view: Forecast) => view.RU.base.rows.slice(0, 2).map(row => [row.month, row.sources.income]);

async function profile(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-03-10T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  return { db: host.bb.storage.database() as unknown as Db & Parameters<typeof restore>[0],
    call: <T = any>(method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<T> };
}

test("листки разобраны при загрузке; после стирания кэша «Бюджет», Россия и IRPF отвечают так же и кэш не пишут", { timeout: 120_000 }, async t => {
  const { db, call } = await profile(t);
  for (const row of [
    { kind: "business", id: "business", name: "Учебная организация" },
    { kind: "client", id: "client", businessId: "business", name: "Учебный работодатель" },
    { kind: "contract", id: "employment", clientId: "client", reference: "T-1" },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "client", contractId: "employment", contour: "employment", currency: "RUB", accountId: "employment-account" });
  for (const month of [1, 2]) await call("registry.employment.upload", { clientId: "client", contractId: "employment", id: `slip-${month}`, type: "payslip",
    year: 2026, month, name: "synthetic.pdf", contentType: "application/pdf", contentBase64: Buffer.from(payslipPdf(payslip(month))).toString("base64") });
  // Was: 0 until a read parsed them.
  assert.equal(kept(db), 2);
  const reads = async () => [income(await call<Forecast>("forecast.view")), await call("russiaTax.year", { year: 2026 }),
    await call("irpf.annual", { year: 2026 }), await call("payroll.view", { clientId: "client", contractId: "employment" })];
  const warm = await reads();
  assert.deepEqual(warm[0], [["2026-03", salary], ["2026-04", salary]]);
  db.prepare("DELETE FROM ledger_payroll_payslips").run();
  // Was: the reads parsed and kept the files again.
  assert.deepEqual(await reads(), warm);
  assert.equal(kept(db), 0);
});

test("копия main c1b6a129 (листки без кэша): «Бюджет» видит зарплату по листкам с первого чтения, кэш не пишется", { timeout: 120_000 }, async t => {
  const { db, call } = await profile(t);
  await restore(db, decode(readFileSync(new URL("../russia-tax/fixtures/snapshot-c1b6a129.json", import.meta.url))));
  assert.equal(kept(db), 0);
  assert.deepEqual(income(await call<Forecast>("forecast.view")), [["2026-03", salary], ["2026-04", salary]]);
  // Was: 2 — the read kept the parsed files.
  assert.equal(kept(db), 0);
});

test("старт разбирает уже загруженные листки в фоне: копия c1b6a129 после перезапуска — кэш на оба листка", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-03-10T10:00:00Z") });
  const host = await setup(t);
  await restore(host.bb.storage.database() as never, decode(readFileSync(new URL("../russia-tax/fixtures/snapshot-c1b6a129.json", import.meta.url))));
  assert.equal(kept(host.bb.storage.database() as unknown as Db), 0);
  const again = await host.harness.lifecycle.reload(next => plugin(next));
  await t.waitFor(() => assert.equal(kept(again.bb.storage.database() as unknown as Db), 2), { timeout: 10_000 });
});
