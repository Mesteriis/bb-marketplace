// Audit (installed version) № 6: the same statement again is «повторов N, новых 0»; a longer one adds only what is new.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setup } from "../server/fixture.ts";

type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
type Preview = { token: string; counts: { insert: number; same: number; conflict: number } };
const revolutHead = "Тип,Продукт,Дата начала,Дата выполнения,Описание,Сумма,Комиссия,Валюта,State,Остаток средств";
const revolut = (rows: string[]) => [revolutHead, ...rows].join("\n") + "\n";
const topUp = "Пополнение,Текущий,2026-12-01 10:00:00,2026-12-01 10:00:00,Пополнение счёта,100.00,0.00,EUR,ВЫПОЛНЕНО,100.00";
const card = "Платеж по карте,Текущий,2026-12-02 11:00:00,2026-12-02 11:00:00,Mercadona Síntesis,-12.00,0.00,EUR,ВЫПОЛНЕНО,88.00";
const more = "Платеж по карте,Текущий,2026-12-03 12:00:00,2026-12-03 12:00:00,Café Síntesis,-3.00,0.00,EUR,ВЫПОЛНЕНО,85.00";

async function stand(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-05T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  const { id } = await call<{ id: string }>("accounts.create", { bank: "Revolut", holder: "Synthetic Holder", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "REVOLT21XXX" } });
  return { call, id };
}
async function load(call: Call, id: string, format: string, content: string) {
  const preview = await call<Preview>("accounts.previewImport", { id, format, content });
  await call("accounts.applyImport", { id, format, content, confirmation: preview.token });
  return preview.counts;
}

test("Revolut: тот же CSV — повторов 2, новых 0, конфликтов 0; длиннее — добавляется только −3 €", async t => {
  const { call, id } = await stand(t);
  assert.deepEqual(await load(call, id, "revolut-csv", revolut([topUp, card])), { insert: 2, same: 0, conflict: 0 });
  assert.deepEqual(await load(call, id, "revolut-csv", revolut([topUp, card])), { insert: 0, same: 2, conflict: 0 });
  assert.deepEqual(await load(call, id, "revolut-csv", revolut([topUp, card, more])), { insert: 1, same: 2, conflict: 0 });
  const account = await call<{ balances: { minor: string }[]; operations?: unknown[] }>("accounts.get", { id });
  assert.equal(account.balances.find(() => true)?.minor, "8500");
});

test("CSV: тот же файл — повторов 2, новых 0; длиннее — новых 1", async t => {
  const { call, id } = await stand(t);
  const csv = (rows: string[]) => ["id,date,amount,currency,description", ...rows].join("\n") + "\n";
  const rows = ["a1,2026-12-01,100.00,EUR,Пополнение", "a2,2026-12-02,-12.00,EUR,Mercadona"];
  assert.deepEqual(await load(call, id, "csv", csv(rows)), { insert: 2, same: 0, conflict: 0 });
  assert.deepEqual(await load(call, id, "csv", csv(rows)), { insert: 0, same: 2, conflict: 0 });
  assert.deepEqual(await load(call, id, "csv", csv([...rows, "a3,2026-12-03,-3.00,EUR,Café"])), { insert: 1, same: 2, conflict: 0 });
});
