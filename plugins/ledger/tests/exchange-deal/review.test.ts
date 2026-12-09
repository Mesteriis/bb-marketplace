// Small slice 18 after the independent review (ledger-core-work/review-small-18.md): the review's experiments as
// literals. Item 1 — what closes an expected credit (an own transfer, a confirmed transfer, a refund: never by itself; a
// row «обмен» by the owner's rule: by itself); item 2 — a candidate «обмен» waiting for the answer is counted once; item 4 —
// a cash wallet refused, a restored copy without the closing step; item 6 — the owner's other sphere on a deal's operation
// refused; a deal over an account of the activity leaves the books. Synthetic data only.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setup } from "../server/fixture.ts";

const ruAccount = { bank: "Т-Банк", holder: "Синтетический Держатель", country: "RU", purpose: "personal", kind: "current", currencies: ["RUB"],
  requisites: { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
    inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" } };
const accountA = { bank: "Banco A Sintético", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } };
const accountB = { bank: "Banco B Sintético", holder: "Synthetic Spouse", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "CAIXESBBXXX" } };
type Call = <T = any>(method: string, input?: object) => Promise<T>;

/** 150 000,00 ₽ out (r1), 830,00 € came to A (e1), 830,00 € expected on B; B's rows «Internal transfer…» are «обмен» by rule. */
async function stand(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20T10:00:00Z") });
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  const load = async (id: string, lines: string[]) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
    const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
    await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  };
  const ru = (await call("accounts.create", ruAccount)).id as string;
  const a = (await call("accounts.create", accountA)).id as string;
  const b = (await call("accounts.create", accountB)).id as string;
  await call("personal.createRule", { id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", match: { kind: "contains", text: "Internal transfer" }, account: b,
    sign: "credit", action: { sphere: "exchange" } });
  await load(ru, ["r1,2026-12-10,-150000.00,RUB,Перевод по номеру телефона · Синтетический Знакомый"]);
  await load(a, ["e1,2026-12-11,830.00,EUR,Transfer from SYNTHETIC FRIEND"]);
  await call("personal.label", { operations: [{ account: ru, id: "r1" }, { account: a, id: "e1" }], sphere: "exchange" });
  const deal = () => call("personal.createExchangeDeal", { debits: [{ account: ru, id: "r1" }], credits: [{ account: a, id: "e1" }],
    expected: [{ account: b, minor: "83000" }] });
  const view = () => call("personal.exchangeDeals", { month: "2026-12" });
  const month = async () => { const es = (await view()).month.ES; return [es.inMinor, es.expectedMinor, es.awaitingMinor]; };
  const db = bb.storage.database() as any;
  return { call, load, ru, a, b, deal, view, month, db, bb };
}

test("проверка, п. 1: свой перевод А → Б 830,00 раньше выписки обмена не закрывает ожидаемое; настоящее поступление по правилу потом закрывает", async t => {
  const s = await stand(t);
  const deal = await s.deal();
  await s.load(s.a, ["a2,2026-12-12,-830.00,EUR,Transfer to Synthetic Spouse"]);
  await s.load(s.b, ["t1,2026-12-13,830.00,EUR,Transferencia de Synthetic Holder"]);
  // The pair A → B is suggested as a transfer: no candidate of the deal.
  assert.deepEqual((await s.call("accounts.transfers")).suggested.map((row: any) => [row.from.id, row.to.id]), [["a2", "t1"]]);
  assert.deepEqual([(await s.view()).deals[0].state, (await s.view()).deals[0].questions], ["expected", []]);
  assert.deepEqual(await s.month(), ["83000", "83000", "0"]);
  // The exchange's own row comes: «обмен» by the rule, it closes.
  await s.load(s.b, ["s2,2026-12-15,830.00,EUR,Internal transfer to contract 0000000"]);
  const after = (await s.view()).deals.find((row: any) => row.id === deal.id);
  assert.deepEqual([after.state, after.credits.map((row: any) => row.id)], ["closed", ["e1", "s2"]]);
  assert.deepEqual(await s.month(), ["166000", "0", "0"]);
  // The own transfer stays the owner's to confirm.
  assert.deepEqual((await s.call("accounts.transfers")).suggested.map((row: any) => [row.from.id, row.to.id]), [["a2", "t1"]]);
});

test("проверка, п. 1: подтверждённый заранее перевод — не кандидат; возврат покупки 830,00 — вопрос владельцу, а не закрытие", async t => {
  const s = await stand(t);
  await s.load(s.a, ["a2,2026-12-12,-830.00,EUR,Transfer to Synthetic Spouse"]);
  await s.load(s.b, ["t1,2026-12-13,830.00,EUR,Transferencia de Synthetic Holder"]);
  await s.call("accounts.linkTransfer", { from: { account: s.a, id: "a2" }, to: { account: s.b, id: "t1" } });
  const deal = await s.deal();
  assert.deepEqual([deal.state, deal.questions], ["expected", []]);
  assert.deepEqual(await s.month(), ["83000", "83000", "0"]);
  // A refund of a purchase of 830,00 on B: the owner's question «one», not a closing; the expected part stays expected.
  await s.load(s.b, ["v1,2026-12-14,830.00,EUR,Devolución compra Tienda Sintética"]);
  const view = (await s.view()).deals[0];
  assert.deepEqual([view.state, view.questions.map((row: any) => [row.reason, row.candidates.map((c: any) => c.id)])], ["expected", [["one", ["v1"]]]]);
  assert.deepEqual(await s.month(), ["83000", "83000", "0"]);
  const refund = (await s.call("personal.operations", { account: s.b })).rows.find((row: any) => row.id === "v1");
  assert.deepEqual([refund.sphere, refund.source], ["personal", "default"]);
});

test("проверка, п. 2 и 4: кандидат «обмен» без шага закрытия — «пришло 1 660,00, ожидается 0, ждёт ответа 830,00», прогноз не добавляет 830,00; так же после восстановления копии", async t => {
  const s = await stand(t);
  await s.deal();
  // The statement row written without the closing step (a path that does not run it): «обмен» by the rule.
  s.db.prepare("INSERT INTO ledger_bank_operations (account, id, date, minor, currency, description) VALUES (?, ?, ?, ?, ?, ?)")
    .run(s.b, "s1", "2026-12-13", "83000", "EUR", "Internal transfer to contract 0000000");
  const check = async (call: Call) => {
    const view = await call("personal.exchangeDeals", { month: "2026-12" });
    assert.deepEqual(view.deals[0].questions.map((row: any) => [row.reason, row.candidates.map((c: any) => c.id)]), [["one", ["s1"]]]);
    assert.deepEqual(view.deals[0].credits.filter((row: any) => row.kind === "expected").map((row: any) => [row.minor, row.awaiting]), [["83000", true]]);
    assert.deepEqual([view.month.ES.inMinor, view.month.ES.expectedMinor, view.month.ES.awaitingMinor], ["166000", "0", "83000"]);
    assert.deepEqual(view.expectedByAccount, []);
    const forecast = await call("forecast.view", {});
    assert.equal(forecast.ES.base.rows[0].sources.exchange.some((row: any) => row.label.startsWith("Обмен: ожидается")), false);
  };
  await check(s.call);
  // A copy restored into another profile: no closing step runs; the same question, nothing counted twice.
  const { capture, decode, restore } = await import("../../src/adapters/bb/backup/snapshot.ts");
  const copy = decode(capture(s.db, "2026-12-20T10:00:00.000Z", 10_000_000));
  const target = await setup(t);
  await restore(target.bb.storage.database() as any, copy);
  const token = await target.unlock();
  await check((method, input = {}) => target.rpc(method, { token, ...input }) as never);
});

test("проверка, п. 4: ожидаемое на кошелёк наличных отклоняется понятным текстом", async t => {
  const s = await stand(t);
  const wallet = (await s.call("accounts.create", { bank: "Наличные EUR", country: "ES", purpose: "personal", kind: "cash", currencies: ["EUR"] })).id;
  await assert.rejects(s.call("personal.createExchangeDeal", { debits: [{ account: s.ru, id: "r1" }], credits: [], expected: [{ account: wallet, minor: "83000" }] }),
    { code: "invalid", message: "Ожидаемое поступление обмена — не на кошелёк наличных: наличные записываются сразу операцией кошелька." });
});

test("проверка, п. 6: сфера не «обмен» на операции сделки отклоняется; массовая разметка называет операцию и не применяет ничего", async t => {
  const s = await stand(t);
  await s.load(s.b, ["s1,2026-12-13,830.00,EUR,Internal transfer to contract 0000000", "c1,2026-12-14,-12.00,EUR,Café Sintético"]);
  const deal = await s.deal();
  assert.equal(deal.state, "closed");
  await assert.rejects(s.call("personal.label", { operations: [{ account: s.b, id: "s1" }], sphere: "personal" }),
    { code: "conflict", message: "Операция в сделке обмена: сначала отмените сделку или уберите её из сделки." });
  await assert.rejects(s.call("personal.label", { operations: [{ account: s.b, id: "c1" }, { account: s.ru, id: "r1" }], sphere: "personal" }),
    { code: "conflict", message: "Операция 10.12.2026 · -150000,00 RUB · Перевод по номеру телефона · Синтетический Знакомый в сделке обмена: сначала отмените сделку или уберите её из сделки." });
  const rows = (await s.call("personal.operations", { month: "2026-12" })).rows;
  assert.deepEqual(["c1", "r1", "s1"].map(id => rows.find((row: any) => row.id === id).sphere), ["personal", "exchange", "exchange"]);
  assert.equal(rows.find((row: any) => row.id === "c1").source, "default");
  // A category alone, or «обмен» itself, is not a change of sphere: allowed.
  await s.call("personal.label", { operations: [{ account: s.ru, id: "r1" }], sphere: "exchange" });
});

test("не проверено проверяющим: сделка с операцией на счёте деятельности, помеченной владельцем как обмен — книги и 303 до и после сделки побайтно", async t => {
  const s = await stand(t);
  const business = (await s.call("accounts.create", { ...accountB, bank: "Banco Actividad Sintético", purpose: "business",
    requisites: { ...accountB.requisites, iban: "ES0700120345030000067890" } })).id;
  const usd = (await s.call("accounts.create", { bank: "Revolut Sintético", holder: "Synthetic Holder", country: "LT", purpose: "personal", kind: "current",
    currencies: ["USD"], requisites: { scheme: "sepa", iban: "LT601010012345678901", bic: "REVOLT21XXX" } })).id;
  await s.load(business, ["x1,2026-12-15,-1000.00,EUR,Cambio de divisas"]);
  await s.load(usd, ["u1,2026-12-15,1100.00,USD,Exchange EUR to USD"]);
  await s.call("personal.label", { operations: [{ account: business, id: "x1" }, { account: usd, id: "u1" }], sphere: "exchange" });
  const answers = async () => JSON.stringify(await Promise.all([s.call("spainTax.quarter", { year: 2026, quarter: 4 }), s.call("irpf.annual", { year: 2026 }),
    ...["issued", "received", "assets", "provisions"].map(book => s.call("books.view", { book, year: 2026, quarter: null }))]));
  const before = await answers();
  const deal = await s.call("personal.createExchangeDeal", { debits: [{ account: business, id: "x1" }], credits: [{ account: usd, id: "u1" }], expected: [] });
  assert.deepEqual([deal.state, deal.rate], ["closed", "0,91"]);
  assert.equal(await answers(), before);
});
