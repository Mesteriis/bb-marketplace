// Small slice 18 after the second recheck (ledger-core-work/review-small-18-r2.md): the reviewer's experiments as literals.
// Item 1 — a deal of an earlier month closed in this month leaves the month's «среднее − уже обменяно» and the end of the
// month as they were; item 2 — a far sum is no candidate; item 3 — the reviewer's surviving mutants. Synthetic data only.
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

/** Three accounts; B's rows «Internal transfer…» are «обмен» by the owner's rule. */
async function stand(t: TestContext, now: string) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(now) });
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
  const db = bb.storage.database() as any;
  /** A statement's balance on a day (the forecast's opening comes from the stored balances). */
  const balance = (account: string, currency: string, on: string, minor: string) => db.prepare(`INSERT OR REPLACE INTO ledger_account_balances
    (account, currency, product, on_date, minor) VALUES (?, ?, 'account', ?, ?)`).run(account, currency, on, minor);
  return { call, load, ru, a, b, balance };
}

test("перепроверка 2, п. 1: сделка 30.12 закрыта поступлением 05.01 — прогноз на конец января тот же, средний обмен января не тронут, итоги месяцев по дате операции", async t => {
  const s = await stand(t, "2027-01-20T10:00:00Z");
  // October and November: 900,00 € «обмен» each; the deal of 30.12: 150 000,00 ₽ out, 830,00 € came to A on 31.12, 830,00 € expected on B.
  await s.load(s.a, ["h1,2026-10-10,900.00,EUR,Hist one", "h2,2026-11-10,900.00,EUR,Hist two", "e2,2026-12-31,830.00,EUR,Transfer from friend",
    "i1,2026-10-01,2000.00,EUR,Synthetic pay", "i2,2026-11-01,2000.00,EUR,Synthetic pay", "i3,2026-12-01,2000.00,EUR,Synthetic pay"]);
  await s.call("personal.label", { operations: [{ account: s.a, id: "i1" }, { account: s.a, id: "i2" }, { account: s.a, id: "i3" }], sphere: "personal" });
  s.balance(s.a, "EUR", "2027-01-02", "300000");
  s.balance(s.b, "EUR", "2027-01-02", "10000");
  await s.load(s.ru, ["r2,2026-12-30,-150000.00,RUB,Перевод · Знакомый"]);
  await s.call("personal.label", { operations: [{ account: s.a, id: "h1" }, { account: s.a, id: "h2" }, { account: s.a, id: "e2" },
    { account: s.ru, id: "r2" }], sphere: "exchange" });
  const deal = await s.call("personal.createExchangeDeal", { debits: [{ account: s.ru, id: "r2" }], credits: [{ account: s.a, id: "e2" }],
    expected: [{ account: s.b, minor: "83000" }] });
  const january = async () => {
    const row = (await s.call("forecast.view", {})).ES.base.rows[0];
    return { month: row.month, end: row.endMinor, exchange: row.exchangeMinor, sources: row.sources.exchange.map((x: any) => [x.label, x.minor]) };
  };
  const totals = async () => Promise.all(["2026-12", "2027-01"].map(async month => (await s.call("personal.exchangeDeals", { month })).month.ES.inMinor));
  const open = await january();
  // The average (900 + 900 + 830) / 3 = 876,66 and the deal's expected 830,00 beside it.
  assert.deepEqual(open.sources, [["Обмен валюты: среднее за 10.2026–12.2026 (пришло − ушло)", "87666"],
    ["Обмен: ожидается по выписке Banco B Sintético •• 6789 (сделка 30.12.2026)", "83000"]]);
  assert.equal(open.exchange, "170666");
  assert.equal(open.end, "680666");
  assert.deepEqual(await totals(), ["83000", "0"]);

  await s.load(s.b, ["s2,2027-01-05,830.00,EUR,Internal transfer to contract"]);
  s.balance(s.b, "EUR", "2027-01-05", "93000");
  assert.equal((await s.call("personal.exchangeDeals", { month: "2026-12" })).deals.find((x: any) => x.id === deal.id).state, "closed");
  const closed = await january();
  // The 830,00 came is in the balance now; January's own average is whole: nothing «уже обменяно» in January.
  assert.deepEqual(closed.sources, [["Обмен валюты: среднее за 10.2026–12.2026 (пришло − ушло)", "87666"]]);
  assert.equal(closed.exchange, "87666");
  // End of January: 3 000,00 + 100,00 on the accounts, 2 000,00 average income, 1 706,66 exchange; after the closing
  // 3 000,00 + 930,00, 2 000,00 and 876,66 — the same 6 806,66 (before the fix: 5 976,66).
  assert.deepEqual([open.end, closed.end], ["680666", "680666"]);
  // The month's totals by the operation's date stay as they are: the closing row is January's.
  assert.deepEqual(await totals(), ["83000", "83000"]);
});

test("перепроверка 2, п. 2: отдельный «обмен» 500,00 в окне сделки — не кандидат: 830,00 остаётся «ожидается», в прогнозе и в отметке счёта", async t => {
  const s = await stand(t, "2026-12-20T10:00:00Z");
  await s.load(s.ru, ["r1,2026-12-10,-150000.00,RUB,Перевод · Знакомый"]);
  await s.load(s.a, ["e1,2026-12-11,830.00,EUR,Transfer from friend"]);
  await s.call("personal.label", { operations: [{ account: s.ru, id: "r1" }, { account: s.a, id: "e1" }], sphere: "exchange" });
  await s.call("personal.createExchangeDeal", { debits: [{ account: s.ru, id: "r1" }], credits: [{ account: s.a, id: "e1" }],
    expected: [{ account: s.b, minor: "83000" }] });
  // Another exchange of the owner: 500,00 € on B two days later, «обмен» by the rule.
  await s.load(s.b, ["x1,2026-12-12,500.00,EUR,Internal transfer other"]);
  const view = await s.call("personal.exchangeDeals", { month: "2026-12" });
  assert.deepEqual(view.deals.map((d: any) => [d.state, d.questions, d.credits.map((c: any) => c.awaiting ?? null)]), [["expected", [], [null, false]]]);
  // «пришло» 830,00 + 500,00; «ожидается» 830,00; nothing waits for an answer.
  assert.deepEqual([view.month.ES.inMinor, view.month.ES.expectedMinor, view.month.ES.awaitingMinor], ["133000", "83000", "0"]);
  assert.deepEqual(view.expectedByAccount, [{ account: s.b, minor: "83000", currency: "EUR" }]);
  const row = (await s.call("forecast.view", {})).ES.base.rows[0];
  assert.deepEqual(row.sources.exchange.map((x: any) => [x.label, x.minor]), [["Обмен: ожидается по выписке Banco B Sintético •• 6789", "83000"]]);
});

test("перепроверка 2, п. 3: «обмен» по правилу, который — сторона предложенного перевода А → Б, не кандидат: прогноз и отметка остатка без «ждёт ответа»", async t => {
  const s = await stand(t, "2026-12-20T10:00:00Z");
  await s.load(s.ru, ["r1,2026-12-10,-150000.00,RUB,Перевод · Знакомый"]);
  await s.load(s.a, ["e1,2026-12-11,830.00,EUR,Transfer from friend"]);
  await s.call("personal.label", { operations: [{ account: s.ru, id: "r1" }, { account: s.a, id: "e1" }], sphere: "exchange" });
  await s.call("personal.createExchangeDeal", { debits: [{ account: s.ru, id: "r1" }], credits: [{ account: s.a, id: "e1" }],
    expected: [{ account: s.b, minor: "83000" }] });
  // The owner moves 830,00 € from A to B; B's statement names it «Internal transfer…», so the rule says «обмен».
  await s.load(s.a, ["a2,2026-12-12,-830.00,EUR,Transfer to Synthetic Spouse"]);
  await s.load(s.b, ["t1,2026-12-13,830.00,EUR,Internal transfer from Synthetic Holder"]);
  const transfers = await s.call("accounts.transfers", {});
  assert.deepEqual(transfers.suggested.map((x: any) => [x.from.id, x.to.id, x.minor]), [["a2", "t1", "83000"]]);
  const view = await s.call("personal.exchangeDeals", { month: "2026-12" });
  assert.deepEqual([view.deals[0].questions, view.deals[0].credits.map((c: any) => c.awaiting ?? null)], [[], [null, false]]);
  assert.deepEqual([view.month.ES.expectedMinor, view.month.ES.awaitingMinor], ["83000", "0"]);
  // The balance's mark and the forecast keep the expected 830,00 (with no filter they would drop it as «ждёт ответа»).
  assert.deepEqual(view.expectedByAccount, [{ account: s.b, minor: "83000", currency: "EUR" }]);
  const row = (await s.call("forecast.view", {})).ES.base.rows[0];
  assert.deepEqual(row.sources.exchange.map((x: any) => [x.label, x.minor]), [["Обмен: ожидается по выписке Banco B Sintético •• 6789", "83000"]]);
});

// Recheck 3 of small slice 18, M25: a deal closed in its own month is no «closed later» — the closing credit is the month's
// exchange done, as before the fix: January's «среднее − уже обменяно» falls by it.
test("перепроверка 3, M25: сделка 10.01 закрыта поступлением 15.01 — в январе «уже обменяно» 830,00, обмен прогноза 900,00 − 830,00", async t => {
  const s = await stand(t, "2027-01-20T10:00:00Z");
  await s.load(s.a, ["h1,2026-10-10,900.00,EUR,Hist one", "h2,2026-11-10,900.00,EUR,Hist two", "h3,2026-12-10,900.00,EUR,Hist three"]);
  await s.load(s.ru, ["r2,2027-01-10,-150000.00,RUB,Перевод · Знакомый"]);
  await s.call("personal.label", { operations: [{ account: s.a, id: "h1" }, { account: s.a, id: "h2" }, { account: s.a, id: "h3" },
    { account: s.ru, id: "r2" }], sphere: "exchange" });
  const deal = await s.call("personal.createExchangeDeal", { debits: [{ account: s.ru, id: "r2" }], credits: [], expected: [{ account: s.b, minor: "83000" }] });
  await s.load(s.b, ["s2,2027-01-15,830.00,EUR,Internal transfer to contract"]);
  assert.equal((await s.call("personal.exchangeDeals", { month: "2027-01" })).deals.find((x: any) => x.id === deal.id).state, "closed");
  const row = (await s.call("forecast.view", {})).ES.base.rows[0];
  assert.equal(row.month, "2027-01");
  assert.deepEqual(row.sources.exchange.map((x: any) => [x.label, x.minor]), [["Обмен валюты: среднее за 10.2026–12.2026 (пришло − ушло)", "90000"],
    ["Уже обменяно в этом месяце", "-83000"]]);
  assert.equal(row.exchangeMinor, "7000");
});

// Recheck 3 of small slice 18, M26: a credit of the next month taken into the deal when it was made (not by a closing) is the
// deal's month's exchange as a closing credit is — January's «уже обменяно» does not count it.
test("перепроверка 3, M26: сделка 30.12 с поступлением 02.01, взятым при оформлении, — в январе «уже обменяно» его нет", async t => {
  const s = await stand(t, "2027-01-20T10:00:00Z");
  await s.load(s.a, ["h1,2026-10-10,900.00,EUR,Hist one", "h2,2026-11-10,900.00,EUR,Hist two", "h3,2026-12-10,900.00,EUR,Hist three",
    "e2,2027-01-02,830.00,EUR,Transfer from friend"]);
  await s.load(s.ru, ["r2,2026-12-30,-75000.00,RUB,Перевод · Знакомый"]);
  await s.call("personal.label", { operations: [{ account: s.a, id: "h1" }, { account: s.a, id: "h2" }, { account: s.a, id: "h3" },
    { account: s.a, id: "e2" }, { account: s.ru, id: "r2" }], sphere: "exchange" });
  await s.call("personal.createExchangeDeal", { debits: [{ account: s.ru, id: "r2" }], credits: [{ account: s.a, id: "e2" }], expected: [] });
  const row = (await s.call("forecast.view", {})).ES.base.rows[0];
  assert.equal(row.month, "2027-01");
  assert.deepEqual(row.sources.exchange.map((x: any) => [x.label, x.minor]), [["Обмен валюты: среднее за 10.2026–12.2026 (пришло − ушло)", "90000"]]);
  assert.equal(row.exchangeMinor, "90000");
});

// Review of money pass 2, item 2: the 830,00 € of 02.01 taken into the December deal leaves January's «уже обменяно» while
// January is current — and is January's exchange once January is history: in the average of 11.2026–01.2027 and in
// January's totals by the operation's date. The roubles stay in RU: never added to euros.
test("перепроверка 3, M26: когда январь стал историей, 830,00 € от 02.01 — в обмене января и в среднем 11.2026–01.2027; рубли отдельно", async t => {
  const s = await stand(t, "2027-02-20T10:00:00Z");
  await s.load(s.a, ["h1,2026-10-10,900.00,EUR,Hist one", "h2,2026-11-10,900.00,EUR,Hist two", "h3,2026-12-10,900.00,EUR,Hist three",
    "e2,2027-01-02,830.00,EUR,Transfer from friend"]);
  await s.load(s.ru, ["r2,2026-12-30,-75000.00,RUB,Перевод · Знакомый"]);
  await s.call("personal.label", { operations: [{ account: s.a, id: "h1" }, { account: s.a, id: "h2" }, { account: s.a, id: "h3" },
    { account: s.a, id: "e2" }, { account: s.ru, id: "r2" }], sphere: "exchange" });
  await s.call("personal.createExchangeDeal", { debits: [{ account: s.ru, id: "r2" }], credits: [{ account: s.a, id: "e2" }], expected: [] });
  const row = (await s.call("forecast.view", {})).ES.base.rows[0];
  assert.equal(row.month, "2027-02");
  // (900,00 + 900,00 + 830,00) / 3 = 876,66.
  assert.deepEqual(row.sources.exchange.map((x: any) => [x.label, x.minor]), [["Обмен валюты: среднее за 11.2026–01.2027 (пришло − ушло)", "87666"]]);
  const totals = async (month: string) => (await s.call("personal.exchangeDeals", { month })).month;
  const [december, january] = [await totals("2026-12"), await totals("2027-01")];
  assert.deepEqual([december.ES.inMinor, january.ES.inMinor], ["90000", "83000"]);
  assert.deepEqual([december.RU.currency, december.RU.outMinor, january.RU.outMinor], ["RUB", "7500000", "0"]);
});
