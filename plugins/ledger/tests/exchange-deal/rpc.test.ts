// The exchange deal through the RPC (small slice 18): 150 000,00 RUB out, 830,00 EUR in on account A, 830,00 EUR expected
// on account B; the statement of B closes it; questions for 829,50, two of 830,00 and a day out of the window; a repeated
// import changes nothing. Synthetic accounts and texts only.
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

async function stand(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-12T10:00:00Z") });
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
  // The owner's rule: B's statement rows «Internal transfer…» are an exchange (review 1: only such a row closes by itself).
  await call("personal.createRule", { id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", match: { kind: "contains", text: "Internal transfer" }, account: b,
    sign: "credit", action: { sphere: "exchange" } });
  await load(ru, ["r1,2026-12-10,-150000.00,RUB,Перевод по номеру телефона · Синтетический Знакомый"]);
  await load(a, ["e1,2026-12-11,830.00,EUR,Transfer from SYNTHETIC FRIEND"]);
  await call("personal.label", { operations: [{ account: ru, id: "r1" }, { account: a, id: "e1" }], sphere: "exchange" });
  const deal = await call("personal.createExchangeDeal", { debits: [{ account: ru, id: "r1" }], credits: [{ account: a, id: "e1" }],
    expected: [{ account: b, minor: "83000" }] });
  const deals = () => call("personal.exchangeDeals", { month: "2026-12" });
  const totals = async () => { const view = await deals(); return (["ES", "RU"] as const).map(region =>
    [region, view.month[region].outMinor, view.month[region].inMinor, view.month[region].expectedMinor]); };
  return { call, load, ru, a, b, deal, deals, totals, db: bb.storage.database() as any };
}

test("сделка: курс 90,36; ушло 150 000,00 RUB, пришло 830,00, ожидается 830,00; выписка Б через 3 дня закрывает; повторный импорт ничего не меняет", async t => {
  const s = await stand(t);
  assert.equal(s.deal.rate, "90,36");
  assert.equal(s.deal.state, "expected");
  assert.deepEqual(await s.totals(), [["ES", "0", "83000", "83000"], ["RU", "15000000", "0", "0"]]);
  assert.deepEqual((await s.deals()).expectedByAccount, [{ account: s.b, minor: "83000", currency: "EUR" }]);
  // The statement of B: 830,00 three days after the deal closes the expected part.
  const statement = ["s1,2026-12-13,830.00,EUR,Internal transfer to contract 0000000"];
  await s.load(s.b, statement);
  const after = await s.deals();
  assert.equal(after.deals.length, 1);
  assert.deepEqual([after.deals[0].state, after.deals[0].rate, after.deals[0].questions], ["closed", "90,36", []]);
  assert.deepEqual(after.deals[0].credits.map((row: any) => [row.kind, row.account, row.id ?? null, row.minor]),
    [["operation", s.a, "e1", "83000"], ["operation", s.b, "s1", "83000"]]);
  assert.deepEqual(await s.totals(), [["ES", "0", "166000", "0"], ["RU", "15000000", "0", "0"]]);
  assert.deepEqual((await s.deals()).expectedByAccount, []);
  // The closing operation counts as an exchange, not as income.
  const operations = await s.call("personal.operations", { account: s.b });
  assert.deepEqual(operations.rows.map((row: any) => [row.id, row.sphere, row.source]), [["s1", "exchange", "rule"]]);
  // The same statement again: nothing changes.
  const before = JSON.stringify(await s.deals());
  await s.load(s.b, statement);
  assert.equal(JSON.stringify(await s.deals()), before);
});

test("сделка: 829,50 — вопрос с кандидатом; две по 830,00 — вопрос; +8 дней — ожидание; ответ владельца закрывает", async t => {
  const s = await stand(t);
  await s.load(s.b, ["s1,2026-12-13,829.50,EUR,Internal transfer"]);
  let view = await s.deals();
  assert.deepEqual([view.deals[0].state, view.deals[0].questions.map((row: any) => [row.reason, row.candidates.map((c: any) => [c.id, c.minor])])],
    ["expected", [["different", [["s1", "82950"]]]]]);
  // Review 1, item 2: 829,50 «обмен» counts in «пришло»; the expected 830,00 waits for the owner's answer, out of «ожидается».
  const month = (await s.deals()).month.ES;
  assert.deepEqual([month.inMinor, month.expectedMinor, month.awaitingMinor], ["165950", "0", "83000"]);
  assert.deepEqual((await s.deals()).expectedByAccount, []);
  await s.load(s.b, ["s2,2026-12-14,830.00,EUR,Internal transfer", "s3,2026-12-15,830.00,EUR,Internal transfer"]);
  view = await s.deals();
  assert.deepEqual(view.deals[0].questions.map((row: any) => [row.reason, row.candidates.map((c: any) => c.id)]), [["several", ["s2", "s3"]]]);
  // The owner's answer: s3.
  const expected = view.deals[0].credits.find((row: any) => row.kind === "expected").id;
  await s.call("personal.closeExpected", { deal: s.deal.id, expected, operation: { account: s.b, id: "s3" } });
  view = await s.deals();
  assert.deepEqual([view.deals[0].state, view.deals[0].questions], ["closed", []]);
  // s1 (829,50) and s2 stay «обмен» by the owner's rule outside the deal: in «пришло» as the rule says.
  assert.deepEqual(await s.totals(), [["ES", "0", "331950", "0"], ["RU", "15000000", "0", "0"]]);
});

test("сделка: поступление вне окна (+8 дней) не закрывает; выписка уже покрывает окно — вопрос «missing»", async t => {
  const s = await stand(t);
  await s.load(s.b, ["s1,2026-12-18,830.00,EUR,Internal transfer"]);
  const view = await s.deals();
  assert.deepEqual([view.deals[0].state, view.deals[0].questions.map((row: any) => [row.reason, row.candidates])], ["expected", [["missing", []]]]);
  // s1 is «обмен» by the rule but out of the window: no candidate. Recheck 3 of small slice 18: the expected part is no longer
  // «ожидается» beside s1 «пришло» (the month counted the same 830,00 twice) — it waits for the owner's answer.
  assert.deepEqual(await s.totals(), [["ES", "0", "166000", "0"], ["RU", "15000000", "0", "0"]]);
  assert.equal((await s.deals()).month.ES.awaitingMinor, "83000");
});

test("копия несёт сделку и её операции; восстановленная сделка читается с тем же ответом", async t => {
  const s = await stand(t);
  const { capture, decode, restore } = await import("../../src/adapters/bb/backup/snapshot.ts");
  const { setup: fresh } = await import("../server/fixture.ts");
  const db = s.db;
  const snapshot = decode(capture(db, "2026-12-12T10:00:00.000Z", 10_000_000));
  assert.ok(["ledger_exchange_deals", "ledger_exchange_deal_operations"].every(table => table in snapshot.tables), Object.keys(snapshot.tables).join(","));
  const target = await fresh(t);
  const targetDb = target.bb.storage.database() as any;
  restore(targetDb, snapshot);
  assert.deepEqual(targetDb.prepare("SELECT count(*) AS n FROM ledger_exchange_deal_operations").get().n, 2);
  assert.equal(JSON.parse(String(targetDb.prepare("SELECT body FROM ledger_exchange_deals").get().body)).credits.length, 2);
});

test("прогноз: месяц сделки с ожиданием — строка обмена «ожидается по выписке» счёта Б; после закрытия — снова по среднему", async t => {
  const s = await stand(t);
  const exchangeOf = async () => {
    const view = await s.call("forecast.view", {});
    const row = view.ES.base.rows[0];
    return [row.month, row.exchangeMinor, row.exchangeByAverage, row.sources.exchange.map((source: any) => source.label)];
  };
  assert.deepEqual(await exchangeOf(), ["2026-12", "83000", false, ["Обмен: ожидается по выписке Banco B Sintético •• 6789"]]);
  await s.load(s.b, ["s1,2026-12-13,830.00,EUR,Internal transfer to contract 0000000"]);
  // No earlier months: no average, and nothing more expected — no exchange line.
  assert.deepEqual(await exchangeOf(), ["2026-12", null, false, []]);
});

test("неизменность: 303/130 квартала, IRPF года, книги и периоды до и после сделки с закрытием — побайтно; чтения сделок и прогноза не пишут", async t => {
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
  // The owner's rule: B's statement rows «Internal transfer…» are an exchange (review 1: only such a row closes by itself).
  await call("personal.createRule", { id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d", match: { kind: "contains", text: "Internal transfer" }, account: b,
    sign: "credit", action: { sphere: "exchange" } });
  await load(ru, ["r1,2026-12-10,-150000.00,RUB,Перевод по номеру телефона · Синтетический Знакомый"]);
  await load(a, ["e1,2026-12-11,830.00,EUR,Transfer from SYNTHETIC FRIEND"]);
  await load(b, ["s1,2026-12-13,830.00,EUR,Internal transfer to contract 0000000"]);
  await call("personal.label", { operations: [{ account: ru, id: "r1" }, { account: a, id: "e1" }], sphere: "exchange" });
  const answers = async () => JSON.stringify(await Promise.all([
    call("spainTax.quarter", { year: 2026, quarter: 4 }), call("irpf.annual", { year: 2026 }), call("periods.view", {}),
    ...["issued", "received", "assets", "provisions"].map(book => call("books.view", { book, year: 2026, quarter: null })),
  ]));
  const before = await answers();
  const deal = await call("personal.createExchangeDeal", { debits: [{ account: ru, id: "r1" }], credits: [{ account: a, id: "e1" }],
    expected: [{ account: b, minor: "83000" }] });
  assert.equal(deal.state, "closed");
  assert.equal(await answers(), before);
  // Reads write nothing: the connection's count of changes stays.
  const db = bb.storage.database() as any;
  const changes = () => Number(db.prepare("SELECT total_changes() AS n").get().n);
  const at = changes();
  await call("personal.exchangeDeals", { month: "2026-12" });
  await call("personal.exchangeDeals", {});
  await call("forecast.view", {});
  await call("budget.month", { month: "2026-12" });
  assert.equal(changes(), at);
});

test("сделка: списание — «обмен» по правилу; два списания; отмена после закрытия возвращает закрывающей операции прежнюю сферу", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-20T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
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
  // The rule marks transfers to this friend as an exchange before the statement comes.
  await call("personal.createRule", { id: "6c1f6a3e-0b4c-4f7a-9a3e-1d2c3b4a5f60", match: { kind: "contains", text: "Синтетический Знакомый" }, account: ru,
    sign: "debit", action: { sphere: "exchange" } });
  await load(ru, ["r1,2026-12-10,-100000.00,RUB,Перевод · Синтетический Знакомый", "r2,2026-12-10,-50000.00,RUB,Перевод · Синтетический Знакомый"]);
  await load(a, ["e1,2026-12-11,830.00,EUR,Transfer from SYNTHETIC FRIEND"]);
  await load(b, ["s1,2026-12-13,830.00,EUR,Internal transfer to contract 0000000"]);
  await call("personal.label", { operations: [{ account: a, id: "e1" }], sphere: "exchange" });
  const spheres = async () => (await call("personal.operations", { month: "2026-12" })).rows
    .map((row: any) => [row.id, row.sphere, row.source]).sort((x: string[], y: string[]) => x[0].localeCompare(y[0]));
  assert.deepEqual(await spheres(), [["e1", "exchange", "owner"], ["r1", "exchange", "rule"], ["r2", "exchange", "rule"], ["s1", "personal", "default"]]);
  const deal = await call("personal.createExchangeDeal", { debits: [{ account: ru, id: "r1" }, { account: ru, id: "r2" }],
    credits: [{ account: a, id: "e1" }], expected: [{ account: b, minor: "83000" }] });
  // Two debits: 150 000,00 RUB over 1 660,00 EUR. The statement row of B is no «обмен» before the deal (no label, no
  // rule): not closed by itself — the owner's question, and «Это оно» closes it (review 1, item 1).
  assert.deepEqual([deal.rate, deal.state, deal.debits.map((row: any) => row.id), deal.questions.map((row: any) => [row.reason, row.candidates.map((c: any) => c.id)])],
    ["90,36", "expected", ["r1", "r2"], [["one", ["s1"]]]]);
  const expectedId = deal.credits.find((row: any) => row.kind === "expected").id;
  assert.equal((await call("personal.closeExpected", { deal: deal.id, expected: expectedId, operation: { account: b, id: "s1" } })).state, "closed");
  // The rule's and the owner's labels stay theirs; the closing credit is an exchange by the deal.
  assert.deepEqual(await spheres(), [["e1", "exchange", "owner"], ["r1", "exchange", "rule"], ["r2", "exchange", "rule"], ["s1", "exchange", "exchange"]]);
  const month = (await call("personal.exchangeDeals", { month: "2026-12" })).month;
  assert.deepEqual([month.RU.outMinor, month.ES.inMinor, month.ES.expectedMinor], ["15000000", "166000", "0"]);
  // Cancelled: the closing credit is what it was before the deal.
  assert.deepEqual(await call("personal.cancelExchangeDeal", { deal: deal.id }), { changed: true });
  assert.deepEqual(await spheres(), [["e1", "exchange", "owner"], ["r1", "exchange", "rule"], ["r2", "exchange", "rule"], ["s1", "personal", "default"]]);
  assert.deepEqual((await call("personal.exchangeDeals", { month: "2026-12" })).deals, []);
  // An expected credit on an account of the business is refused, with the reason.
  const business = (await call("accounts.create", { ...accountB, requisites: { ...accountB.requisites, iban: "ES0700120345030000067890" }, purpose: "business" })).id;
  await assert.rejects(call("personal.createExchangeDeal", { debits: [{ account: ru, id: "r1" }], credits: [], expected: [{ account: business, minor: "83000" }] }),
    { code: "invalid", message: "Ожидаемое поступление обмена — только на личный счёт: обмен — личные деньги, счёт деятельности autónomo в сделку не входит." });
});
