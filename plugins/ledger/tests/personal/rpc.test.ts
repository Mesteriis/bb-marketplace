import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { sessionRefusedMessage } from "../../src/adapters/bb/access/session-refusal.ts";
import { setup } from "../server/fixture.ts";
import { payslipPdf } from "../payroll/payslip-fixture.ts";
import { statementPdf } from "../payroll/statement-fixture.ts";

const personalAccount = {
  bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" },
};
const rubAccount = {
  bank: "Т-Банк", holder: "Синтетический Держатель", country: "RU", purpose: "personal", kind: "current", currencies: ["RUB"],
  requisites: { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
    inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" },
};
const contract = { clientId: "client", contractId: "deal" };
type Row = { account: string; id: string; sphere: string; category: string | null; source: string; reason: string | null;
  invoice: unknown; expense: unknown; minor: string; currency: string };
type Call = (method: string, input?: object) => Promise<unknown>;

async function profile(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, rpc, unlock, post } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input });
  for (const row of [
    { kind: "business", id: "biz", name: "Синтетический предприниматель" },
    { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент" },
    { kind: "contract", id: "deal", clientId: "client", reference: "A-1", importedArchive: "arch" },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { ...contract, contour: "autonomo", currency: "EUR", accountId: "bbva-autonomo" });
  // The settlement key becomes an owner account on the next sync.
  await call("accounts.list");
  const { id: personal } = await call("accounts.create", personalAccount) as { id: string };
  const { id: rub } = await call("accounts.create", rubAccount) as { id: string };
  return { bb, rpc, post, token, call, db: bb.storage.database(), personal, rub };
}

async function csv(call: Call, id: string, lines: string[]) {
  const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
  const preview = await call("accounts.previewImport", { id, format: "csv", content }) as { token: string };
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
}

async function rows(call: Call, filter: object = {}) {
  return (await call("personal.operations", filter) as { rows: Row[] }).rows;
}
const brief = (row: Row) => [row.id, row.sphere, row.category, row.source];

test("умолчания: перевод между своими, оплата клиента, трата личной карты", async t => {
  const { call, db, personal } = await profile(t);
  const digest = createHash("sha256").update(Buffer.from([0])).digest("hex");
  db.prepare("INSERT INTO imported_invoices VALUES ('arch',2026,1,'2026-10','EUR','717500',X'00',?,X'00',?)").run(digest, digest);
  await csv(call, "bbva-autonomo", ["a1,2026-11-10,7175.00,EUR,Оплата счёта № 1", "a2,2026-11-12,-200.00,EUR,Перевод себе",
    "a3,2026-11-13,-15.00,EUR,Gestoría"]);
  await csv(call, personal, ["p1,2026-11-13,200.00,EUR,Traspaso recibido", "p2,2026-11-14,-12.50,EUR,Café Síntesis"]);
  const input = { ...contract, operation: { account: "bbva-autonomo", id: "a1" }, invoice: { archive: "arch", year: 2026, number: 1 }, feeMinor: "0" };
  const proposal = await call("bank.propose", input) as { token: string };
  await call("bank.confirm", { ...input, confirmation: proposal.token, reason: null });
  const { suggested } = await call("accounts.transfers") as { suggested: { from: object; to: object }[] };
  await call("accounts.confirmTransfer", { from: suggested[0].from, to: suggested[0].to });

  const all = await rows(call);
  assert.deepEqual(all.map(brief), [
    ["p2", "personal", null, "default"],
    ["a3", "business", null, "default"],
    ["p1", "transfer", null, "transfer"],
    ["a2", "transfer", null, "transfer"],
    ["a1", "business", "income-clients", "default"],
  ]);
  assert.deepEqual(all.find(row => row.id === "a1")?.invoice, { archive: "arch", year: 2026, number: 1 });
  await assert.rejects(call("personal.label", { operations: [{ account: personal, id: "p1" }], sphere: "personal" }),
    { code: "conflict" });
  // A debit never stands in an income category.
  await assert.rejects(call("personal.label", { operations: [{ account: personal, id: "p2" }], category: "income-other" }),
    { code: "invalid" });
  assert.deepEqual((await rows(call, { category: "none", region: "ES", sphere: "personal" })).map(row => row.id), ["p2"]);
  assert.deepEqual((await rows(call, { search: "síntesis" })).map(row => row.id), ["p2"]);
});

test("умолчания: зарплата по листку → employment/«Зарплата», notSalary остаётся неразмеченной", async t => {
  const { call } = await profile(t);
  const employment = { clientId: "client", contractId: "job" };
  await call("registry.add", { kind: "contract", id: "job", clientId: "client", reference: "T-1" });
  await call("registry.setSettlement", { ...employment, contour: "employment", currency: "RUB", accountId: "employment-account" });
  await call("registry.employment.upload", { ...employment, id: "october", type: "payslip", year: 2026, month: 10,
    name: "synthetic.pdf", contentType: "application/pdf", contentBase64: Buffer.from(payslipPdf()).toString("base64") });
  const pdf = { ...employment, format: "pdf", content: Buffer.from(statementPdf()).toString("base64") };
  const preview = await call("payroll.previewImport", pdf) as { token: string };
  await call("payroll.applyImport", { ...pdf, confirmation: preview.token });
  const oct06 = "tbank:2026-10-06T09:15/2026-10-06T09:15/4250000/1234";
  await call("payroll.mark", { ...employment, operation: oct06, action: { kind: "notSalary" } });
  const own = await rows(call, { account: "employment-account" });
  assert.deepEqual(own.map(brief), [
    ["tbank:2026-11-29T22:37/2026-11-30T04:13/-4900/9629", "personal", null, "default"],
    ["tbank:2026-11-05T12:40/2026-11-05T12:40/5950000/1234", "employment", "income-salary", "default"],
    ["tbank:2026-10-21T10:00/2026-10-21T10:02/4250000/1234", "employment", "income-salary", "default"],
    [oct06, "personal", null, "default"],
    ["tbank:2026-10-01T08:00/2026-10-01T08:01/-120050/4321", "personal", null, "default"],
  ]);
});

test("правило MERCADONA → Продукты: при импорте, «Применить к прошлым» 3 → 3, ручная разметка остаётся", async t => {
  const { call, personal } = await profile(t);
  await csv(call, personal, ["m1,2026-11-01,-10.00,EUR,MERCADONA SINTESIS 1", "m2,2026-11-02,-20.00,EUR,Mercadona Sintesis 2",
    "m3,2026-11-03,-30.00,EUR,compra mercadona 3", "m4,2026-11-04,-40.00,EUR,MERCADONA 4", "c1,2026-11-05,-5.00,EUR,Cafe"]);
  await call("personal.label", { operations: [{ account: personal, id: "m4" }], category: "home" });
  const ruleId = "0b6b8a3e-6f0c-4d8a-9a51-2f0f5c111111";
  const rule = { id: ruleId, match: { kind: "contains", text: "MERCADONA" }, action: { category: "groceries" } };
  await call("personal.createRule", rule);
  // A repeat of the same request returns the rule saved the first time; another body under the id is a conflict.
  assert.equal((await call("personal.createRule", rule) as { id: string }).id, ruleId);
  await assert.rejects(call("personal.createRule", { ...rule, action: { category: "cafe" } }), { code: "conflict" });
  // Past operations keep their labels until the owner applies the rule.
  assert.deepEqual((await rows(call, { category: "groceries" })).map(row => row.id), []);
  await csv(call, personal, ["m5,2026-11-20,-50.00,EUR,MERCADONA NUEVA"]);
  assert.deepEqual((await rows(call, { category: "groceries" })).map(brief), [["m5", "personal", "groceries", "rule"]]);

  const preview = await call("personal.previewRule", { id: ruleId }) as { count: number; byCategory: unknown; token: string };
  assert.deepEqual([preview.count, preview.byCategory], [3, [{ sphere: null, category: "groceries", count: 3 }]]);
  assert.deepEqual(await call("personal.applyRule", { id: ruleId, confirmation: preview.token }), { ruleId, changed: 3 });
  assert.deepEqual(await call("personal.applyRule", { id: ruleId, confirmation: preview.token }), { ruleId, changed: 3 });
  assert.equal((await call("personal.previewRule", { id: ruleId }) as { count: number }).count, 0);
  await assert.rejects(call("personal.applyRule", { id: ruleId, confirmation: "0".repeat(64) }), { code: "conflict" });
  assert.deepEqual((await rows(call, { category: "groceries" })).map(row => row.id), ["m5", "m3", "m2", "m1"]);
  assert.deepEqual((await rows(call, { search: "MERCADONA 4" })).map(brief), [["m4", "personal", "home", "owner"]]);

  // An evil expression is refused when saved.
  await assert.rejects(call("personal.createRule", { id: "0b6b8a3e-6f0c-4d8a-9a51-2f0f5c222222",
    match: { kind: "regex", text: "(a+)+$" }, action: { category: "groceries" } }), { code: "invalid" });
  const second = { id: "0b6b8a3e-6f0c-4d8a-9a51-2f0f5c333333", match: { kind: "pattern", text: "cafe|bar" }, action: { category: "cafe" } };
  await call("personal.createRule", second);
  assert.deepEqual((await call("personal.reorderRules", { order: [second.id, ruleId] }) as { rules: { id: string; position: number }[] })
    .rules.map(row => [row.id, row.position]), [[second.id, 0], [ruleId, 1]]);
  assert.deepEqual(await call("personal.deleteRule", { id: second.id }), { deleted: true });
  assert.deepEqual(await call("personal.deleteRule", { id: second.id }), { deleted: false });
});

test("деловая трата с личной карты: business, расход со связью «Потрачено», в итогах autónomo, не в личном", async t => {
  const { call, personal } = await profile(t);
  await csv(call, personal, ["b1,2026-11-07,-60.50,EUR,AMAZON BUSINESS SINTESIS", "g1,2026-11-08,-20.00,EUR,MERCADONA"]);
  await call("personal.label", { operations: [{ account: personal, id: "b1" }], sphere: "business", category: "business-costs" });
  await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "bank-synthetic", supplier: "Amazon Business",
    category: "equipment", date: "2026-11-07", minor: "6050", currency: "EUR", basis: "Деловая трата с личной карты" } });
  await call("expenses.linkSpent", { projectId: "_general", expenseId: "bank-synthetic", spent: { account: personal, operationId: "b1" } });
  const [business] = await rows(call, { sphere: "business" });
  assert.deepEqual([business.id, business.expense], ["b1", { projectId: "_general", expenseId: "bank-synthetic" }]);
  const summary = await call("personal.summary", { month: "2026-11" }) as { regions: { region: string; currencies: {
    currency: string; spheres: unknown; expenses: unknown }[] }[] };
  const eur = summary.regions[0].currencies[0];
  assert.deepEqual(eur.spheres, [
    { sphere: "personal", incomeMinor: "0", expensesMinor: "2000", netMinor: "-2000" },
    { sphere: "business", incomeMinor: "0", expensesMinor: "6050", netMinor: "-6050" },
  ]);
  assert.deepEqual(summary.regions[1], { region: "RU", currencies: [] });
});

test("итоги: EUR и RUB раздельно, переводы и excluded не входят, возврат уменьшает траты", async t => {
  const { call, personal, rub } = await profile(t);
  await csv(call, personal, ["e1,2026-11-03,-42.50,EUR,Compra", "e2,2026-11-04,12.50,EUR,Devolución compra",
    "e3,2026-11-05,-500.00,EUR,Ошибка банка", "e4,2026-10-05,-10.00,EUR,Compra"]);
  await csv(call, rub, ["r1,2026-11-06,-1500.00,RUB,Пятёрочка"]);
  const key = (id: string) => ({ account: personal, id });
  await call("personal.label", { operations: [key("e1"), key("e2"), key("e4")], category: "groceries" });
  await call("personal.label", { operations: [key("e3")], sphere: "excluded", reason: "Ошибка банка, возвращено" });
  await call("personal.label", { operations: [{ account: rub, id: "r1" }], category: "groceries" });
  const summary = await call("personal.summary", { month: "2026-11" });
  assert.deepEqual(summary, { month: "2026-11", regions: [
    { region: "ES", currencies: [{ currency: "EUR", incomeMinor: "0", expensesMinor: "3000", netMinor: "-3000",
      expenses: [{ category: "groceries", minor: "3000", sharePercent: 100 }], income: [],
      spheres: [{ sphere: "personal", incomeMinor: "0", expensesMinor: "3000", netMinor: "-3000" }],
      previous: { incomeMinor: "0", expensesMinor: "1000" }, average: { incomeMinor: "0", expensesMinor: "333" } }] },
    { region: "RU", currencies: [{ currency: "RUB", incomeMinor: "0", expensesMinor: "150000", netMinor: "-150000",
      expenses: [{ category: "groceries", minor: "150000", sharePercent: 100 }], income: [],
      spheres: [{ sphere: "personal", incomeMinor: "0", expensesMinor: "150000", netMinor: "-150000" }],
      previous: { incomeMinor: "0", expensesMinor: "0" }, average: { incomeMinor: "0", expensesMinor: "0" } }] },
  ] });
  const [excluded] = await rows(call, { sphere: "excluded" });
  assert.deepEqual([excluded.id, excluded.reason], ["e3", "Ошибка банка, возвращено"]);
});

test("повтор разметки пачкой — одно изменение; отказ сеанса до обработчика ничего не меняет", async t => {
  const { call, rpc, post, token, db, personal } = await profile(t);
  await csv(call, personal, ["x1,2026-11-01,-1.00,EUR,Uno", "x2,2026-11-02,-2.00,EUR,Dos"]);
  const input = { operations: [{ account: personal, id: "x1" }, { account: personal, id: "x2" }], category: "cafe" };
  assert.equal((await call("personal.label", input) as { changed: number }).changed, 2);
  assert.equal((await call("personal.label", input) as { changed: number }).changed, 0);
  const journal = () => db.prepare("SELECT action FROM ledger_personal_journal").all().map(row => (row as { action: string }).action);
  assert.deepEqual(journal(), ["label"]);

  await post("/owner/revoke", token);
  const relabel = { ...input, category: "groceries" };
  await assert.rejects(rpc("personal.label", { token, ...relabel }), { code: "forbidden", message: sessionRefusedMessage });
  assert.deepEqual(journal(), ["label"]);
  const { unlock } = { unlock: async () => {
    const response = await post("/owner/unlock", "A".repeat(43));
    return (await response.json() as { token: string }).token;
  } };
  const fresh = await unlock();
  assert.equal((await rpc("personal.label", { token: fresh, ...relabel }) as { changed: number }).changed, 2);
  assert.equal((await rpc("personal.label", { token: fresh, ...relabel }) as { changed: number }).changed, 0);
  assert.deepEqual(journal(), ["label", "label"]);
  // «Сбросить» returns the operations to the defaults.
  assert.equal((await rpc("personal.label", { token: fresh, operations: input.operations, clear: true }) as { changed: number }).changed, 2);
  assert.deepEqual((await rows((method, value = {}) => rpc(method, { token: fresh, ...value }))).map(brief),
    [["x2", "personal", null, "default"], ["x1", "personal", null, "default"]]);
});

test("категории: создать (повтор — та же), переименовать, скрыть; скрытая не принимается для разметки", async t => {
  const { call, personal } = await profile(t);
  await csv(call, personal, ["k1,2026-11-01,-1.00,EUR,Корм"]);
  const own = { id: "7d4b1c2e-0000-4000-8000-000000000001", name: "Кошка", type: "expense" };
  const created = await call("personal.createCategory", own);
  assert.deepEqual(created, { ...own, hidden: false, builtin: false });
  assert.deepEqual(await call("personal.createCategory", own), created);
  await assert.rejects(call("personal.createCategory", { ...own, id: "7d4b1c2e-0000-4000-8000-000000000002" }), { code: "conflict" });
  assert.deepEqual(await call("personal.renameCategory", { id: "groceries", name: "Еда дома" }),
    { id: "groceries", name: "Еда дома", type: "expense", hidden: false, builtin: true });
  await call("personal.hideCategory", { id: own.id, hidden: true });
  await assert.rejects(call("personal.label", { operations: [{ account: personal, id: "k1" }], category: own.id }), { code: "invalid" });
  const { categories } = await call("personal.categories") as { categories: { id: string; hidden: boolean }[] };
  assert.equal(categories.length, 27);
  assert.equal(categories.find(row => row.id === own.id)?.hidden, true);
});

const uuid = (n: number) => `9a6b8a3e-6f0c-4d8a-9a51-${String(n).padStart(12, "0")}`;

test("разметка правилами не роняет импорт: сломанное правило в базе — импорт проходит, операции по умолчанию", async t => {
  const { call, db, personal } = await profile(t);
  db.prepare("INSERT INTO ledger_personal_rules (id, position, body, applied) VALUES (?, 0, ?, NULL)")
    .run(uuid(1), JSON.stringify({ id: uuid(1), match: { kind: "regex", text: ".*.*.*x" }, action: { category: "groceries" } }));
  await csv(call, personal, ["i1,2026-11-01,-1.00,EUR,aaaaaaaa"]);
  assert.deepEqual((await rows(call)).map(brief), [["i1", "personal", null, "default"]]);
});

test("«Применить к прошлым» ставит поля, не заданные владельцем; итог не зависит от порядка", async t => {
  const { call, personal } = await profile(t);
  await csv(call, personal, ["b1,2026-11-07,-60.50,EUR,AMAZON EU", "b2,2026-11-08,-10.00,EUR,AMAZON EU"]);
  // b1: the owner's category first, then the rule; b2 is imported after the rule and labelled by the owner then.
  await call("personal.label", { operations: [{ account: personal, id: "b1" }], category: "home" });
  const rule = { id: uuid(2), match: { kind: "contains", text: "amazon" }, action: { sphere: "business", category: "business-costs" } };
  await call("personal.createRule", rule);
  const preview = await call("personal.previewRule", { id: rule.id }) as { count: number; token: string };
  assert.equal(preview.count, 2);
  await call("personal.applyRule", { id: rule.id, confirmation: preview.token });
  await call("personal.label", { operations: [{ account: personal, id: "b2" }], category: "home" });
  assert.deepEqual((await rows(call)).map(brief), [["b2", "business", "home", "owner"], ["b1", "business", "home", "owner"]]);
});

test("удаление и изменение правила пересчитывают его прежнюю разметку; предпросмотр изменения называет число", async t => {
  const { call, personal } = await profile(t);
  await csv(call, personal, ["m1,2026-11-01,-1.00,EUR,MERCADONA", "m2,2026-11-02,-2.00,EUR,MERCADONA", "l1,2026-11-03,-3.00,EUR,LIDL"]);
  const wide = { id: uuid(3), match: { kind: "pattern", text: "mercadona|lidl" }, action: { category: "groceries" } };
  const shop = { id: uuid(4), match: { kind: "contains", text: "lidl" }, action: { category: "home" } };
  await call("personal.createRule", wide);
  await call("personal.createRule", shop);
  const preview = await call("personal.previewRule", { id: wide.id }) as { token: string; count: number };
  assert.equal(preview.count, 3);
  await call("personal.applyRule", { id: wide.id, confirmation: preview.token });
  // Narrowed to «mercadona»: l1 falls to the next rule that matches it now.
  const narrowed = { ...wide, match: { kind: "contains", text: "mercadona" } };
  assert.deepEqual(await call("personal.ruleImpact", { ...narrowed }), { count: 1 });
  await call("personal.updateRule", narrowed);
  assert.deepEqual((await rows(call)).map(brief), [
    ["l1", "personal", "home", "rule"], ["m2", "personal", "groceries", "rule"], ["m1", "personal", "groceries", "rule"]]);
  // Deleted: its operations return to the defaults.
  assert.deepEqual(await call("personal.ruleImpact", { id: wide.id, delete: true }), { count: 2 });
  await call("personal.deleteRule", { id: wide.id });
  assert.deepEqual((await rows(call)).map(brief), [
    ["l1", "personal", "home", "rule"], ["m2", "personal", null, "default"], ["m1", "personal", null, "default"]]);
});

test("пустая ручная разметка не пишется: одна причина без «не учитывать» — отказ; правило с исключением — с причиной", async t => {
  const { call, db, personal } = await profile(t);
  await csv(call, personal, ["p1,2026-11-01,-1.00,EUR,TAXI"]);
  const key = { account: personal, id: "p1" };
  await assert.rejects(call("personal.label", { operations: [key], reason: "Просто так" }), { code: "invalid" });
  await assert.rejects(call("personal.label", { operations: [key] }), { code: "invalid" });
  assert.equal((db.prepare("SELECT owner FROM ledger_personal_labels WHERE id='p1'").get() as { owner: unknown } | undefined)?.owner, null);
  // Clearing the category back to the rule's: an owner label without fields is no label.
  await call("personal.label", { operations: [key], category: "transport" });
  await call("personal.label", { operations: [key], clear: true });
  assert.equal((db.prepare("SELECT owner FROM ledger_personal_labels WHERE id='p1'").get() as { owner: unknown } | undefined)?.owner, null);
  await assert.rejects(call("personal.createRule", { id: uuid(5), match: { kind: "contains", text: "taxi" }, action: { sphere: "excluded" } }),
    { code: "invalid" });
  const rule = { id: uuid(6), match: { kind: "contains", text: "taxi" }, action: { sphere: "excluded", reason: "Возмещено работодателем" } };
  await call("personal.createRule", rule);
  const preview = await call("personal.previewRule", { id: rule.id }) as { token: string };
  await call("personal.applyRule", { id: rule.id, confirmation: preview.token });
  const [row] = await rows(call);
  assert.deepEqual([row.sphere, row.reason, row.source], ["excluded", "Возмещено работодателем", "rule"]);
});

test("правило, которое проходит схему, но не собирается, не ломает раздел и удаляется с экрана", async t => {
  const { call, db, personal } = await profile(t);
  for (const [index, text] of ["a|", "*", "|", Array.from({ length: 21 }, (_, n) => `w${n}`).join("|")].entries()) {
    db.prepare("INSERT INTO ledger_personal_rules (id, position, body, applied) VALUES (?, ?, ?, NULL)")
      .run(uuid(20 + index), index, JSON.stringify({ id: uuid(20 + index), match: { kind: "pattern", text }, action: { category: "groceries" } }));
  }
  await csv(call, personal, ["u1,2026-11-01,-1.00,EUR,aaaa"]);
  assert.deepEqual((await rows(call)).map(brief), [["u1", "personal", null, "default"]]);
  assert.equal((await call("personal.summary", { month: "2026-11" }) as { regions: unknown[] }).regions.length, 2);
  const listed = await call("personal.rules") as { rules: unknown[]; broken: { id: string }[] };
  assert.deepEqual([listed.rules, listed.broken.map(row => row.id)], [[], [uuid(20), uuid(21), uuid(22), uuid(23)]]);
  await call("personal.createRule", { id: uuid(30), match: { kind: "contains", text: "aaaa" }, action: { category: "cafe" } });
  assert.deepEqual(await call("personal.deleteRule", { id: uuid(20) }), { deleted: true });
  assert.equal((await call("personal.rules") as { broken: unknown[] }).broken.length, 3);
});
