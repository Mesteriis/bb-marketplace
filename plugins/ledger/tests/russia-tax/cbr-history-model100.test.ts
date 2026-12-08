// Review 1 of the rates history slice, finding 1, through the plugin's RPC: a Bank of Russia history with the whole of
// 2024 missing (as the version before the fix could leave it after an empty answer) never gives the payment of 14.06.2024
// the rate of 30.12.2023 — the month has no rate and the year is incomplete, as before the history; the gap is seen and
// «Обновить» asks it again, then the month has the rate of 14.06.2024. Synthetic payslip, network substituted.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RussiaYearView } from "../../src/core/russia-tax/contract.ts";
import { cbrHistoryRunsTable, cbrHistoryTable, dataHasRub } from "../../src/adapters/bb/russia-tax/cbr-history.ts";
import { payslipPdf } from "../payroll/payslip-fixture.ts";
import { setup } from "../server/fixture.ts";

const nb = " ";
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const dotted = (date: string) => date.split("-").reverse().join(".");
/** The stand-in bank sets a rate Tuesday to Saturday: 90,1234 every time. */
const setting = (day: string) => [2, 3, 4, 5, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
const source = "https://www.cbr.ru/scripts/XML_dynamic.asp?date_req1=01/01/2024&date_req2=31/12/2024&VAL_NM_RQ=R01239";

test("история без 2024 года: выплата 14.06.2024 — курса нет, год неполный; «Обновить» догружает разрыв — курс 14.06.2024", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-08T09:00:00Z") });
  const urls: string[] = [];
  t.mock.method(globalThis, "fetch", async (target: string) => {
    urls.push(String(target));
    const params = new URL(String(target)).searchParams;
    const iso = (text: string | null) => (text ?? "").split("/").reverse().join("-");
    const records: string[] = [];
    for (let day = iso(params.get("date_req1")); day <= iso(params.get("date_req2")); day = shift(day, 1)) {
      if (setting(day)) records.push(`<Record Date="${dotted(day)}" Id="R01239"><Nominal>1</Nominal><Value>90,1234</Value><VunitRate>90,1234</VunitRate></Record>`);
    }
    return new Response(`<?xml version="1.0" encoding="windows-1251"?><ValCurs ID="R01239" DateRange1="${dotted(iso(params.get("date_req1")))}" `
      + `DateRange2="${dotted(iso(params.get("date_req2")))}" name="Foreign Currency Market Dynamic">${records.join("")}</ValCurs>`, { status: 200 });
  });
  const host = await setup(t);
  const token = await host.unlock();
  const call = <T = any>(method: string, value: object = {}) => host.rpc(method, { ...value, token }) as Promise<T>;
  const db = host.bb.storage.database() as any;
  // The history as the version before the fix left it: covered 08.12.2021–08.12.2026, no rate set in 2024.
  for (let day = "2021-12-08"; day <= "2026-12-08"; day = shift(day, 1)) {
    if (!setting(day) || day.startsWith("2024-")) continue;
    db.prepare(`INSERT INTO ${cbrHistoryTable} (date, body) VALUES (?, ?)`).run(day, JSON.stringify({ date: day, value: "90.1234", nominal: 1,
      source: "https://www.cbr.ru/scripts/XML_dynamic.asp?date_req1=01/01/2023&date_req2=31/12/2023&VAL_NM_RQ=R01239", receivedAt: "2026-12-08T08:00:00.000Z" }));
  }
  db.prepare(`INSERT INTO ${cbrHistoryRunsTable} (id, body) VALUES ('old', ?)`).run(JSON.stringify({ id: "old", trigger: "auto", day: "2026-12-08",
    until: "2026-12-08", startedAt: "2026-12-08T08:00:00.000Z", finishedAt: "2026-12-08T08:00:05.000Z", received: 1000, left: 0, error: null,
    coverage: { from: "2021-12-08", through: "2026-12-08" } }));
  for (const row of [
    { kind: "business", id: "business", name: "Учебная организация" },
    { kind: "client", id: "client", businessId: "business", name: "Учебный работодатель" },
    { kind: "contract", id: "employment", clientId: "client", reference: "T-1" },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "client", contractId: "employment", contour: "employment", currency: "RUB", accountId: "employment-account" });
  // May 2024: 300 000 ₽, НДФЛ 41 000 ₽, paid on 14.06.2024.
  const lines = ["РАСЧЕТНЫЙ ЛИСТОК ЗА МАЙ 2024", `Начислено: 300${nb}000,00 Удержано: 41${nb}000,00`, "Оплата по окладу май 2024 300 000,00 НДФЛ май 2024 41 000,00",
    `К выплате: 259${nb}000,00 Выплачено: 259${nb}000,00`, "Зарплата за месяц (Банк, вед. № 5 от 14.06.24) май 2024 259 000,00"];
  await call("registry.employment.upload", { clientId: "client", contractId: "employment", id: "slip-5", type: "payslip", year: 2024, month: 5,
    name: "synthetic.pdf", contentType: "application/pdf", contentBase64: Buffer.from(payslipPdf(lines)).toString("base64") });
  // Finding 4 of review 1: an uploaded payslip makes the rouble's rate needed, parsed or not. Small slice 12 parses at the
  // upload and the start and keeps the owner's accounts after the registry (here a RUB account of the contract's settlement),
  // so the state «a payslip uploaded, not parsed, no rouble elsewhere» (a start whose background parse has not run yet) is
  // made explicitly inside a transaction, read, and rolled back.
  assert.equal(db.prepare("SELECT count(*) AS n FROM ledger_payroll_payslips").get().n, 1);
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM ledger_payroll_payslips").run();
    db.prepare("UPDATE ledger_owner_accounts SET body=json_set(body, '$.currencies', json('[\"EUR\"]'))").run();
    assert.deepEqual([db.prepare("SELECT count(*) AS n FROM ledger_payroll_payslips").get().n,
      db.prepare("SELECT count(*) AS n FROM ledger_registry_records WHERE kind='employmentDocument'").get().n], [0, 1]);
    assert.equal(dataHasRub(db), true);
    // The same without the payslip (the document now a tax certificate): nothing needs the rouble.
    db.prepare("UPDATE ledger_registry_records SET body=json_set(body, '$.type', 'taxCertificate') WHERE kind='employmentDocument'").run();
    assert.equal(dataHasRub(db), false);
  } finally {
    db.exec("ROLLBACK");
  }

  const before = await call<RussiaYearView>("russiaTax.year", { year: 2024 });
  // Was: the rate of 30.12.2023 for 14.06.2024 (167 days older), complete.
  assert.deepEqual([before.spain.months[0].rateDate, before.spain.months[0].rate, before.spain.complete], ["2024-06-14", null, false]);
  assert.deepEqual((await call("russiaTax.cbrHistory")).gaps, [{ from: "2023-12-31", until: "2024-12-31" }]);
  assert.deepEqual(urls, []);

  const view = await call("russiaTax.refreshCbrHistory");
  assert.deepEqual([view.gaps, view.run.error], [[], null]);
  assert.deepEqual(urls, ["https://www.cbr.ru/scripts/XML_dynamic.asp?date_req1=31/12/2023&date_req2=31/12/2023&VAL_NM_RQ=R01239", source]);
  const after = await call<RussiaYearView>("russiaTax.year", { year: 2024 });
  assert.deepEqual([after.spain.months[0].rate, after.spain.complete], [{ date: "14.06.2024", value: "90.1234", nominal: 1, source }, true]);
});
