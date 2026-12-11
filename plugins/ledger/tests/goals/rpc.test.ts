import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { sessionRefusedMessage } from "../../src/adapters/bb/access/session-refusal.ts";
import type { ForecastCardView, ForecastView } from "../../src/core/forecast/contract.ts";
import type { GoalsListView } from "../../src/core/goals/contract.ts";
import type { AnnualView } from "../../src/core/irpf/contract.ts";
import { setup } from "../server/fixture.ts";

const esAccount = {
  bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" },
};
const ruAccount = {
  bank: "Т-Банк", holder: "Синтетический Держатель", country: "RU", purpose: "personal", kind: "current", currencies: ["RUB"],
  requisites: { scheme: "ru", account: "40702810700000004321", bik: "044525999", correspondentAccount: "30101810600000000999",
    inn: "7700000000", kpp: "770001001", bankName: "АО «Синтетический банк»" },
};
type Call = <T = unknown>(method: string, input?: object) => Promise<T>;

async function profile(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T10:00:00Z") });
  const { bb, rpc, unlock, post } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  const { id: es } = await call<{ id: string }>("accounts.create", esAccount);
  const { id: ru } = await call<{ id: string }>("accounts.create", ruAccount);
  const db = bb.storage.database();
  const balance = db.prepare("INSERT INTO ledger_account_balances (account, currency, product, on_date, minor) VALUES (?, ?, ?, ?, ?)");
  balance.run(es, "EUR", "account", "2026-12-01", "500000");
  balance.run(ru, "RUB", "account", "2026-12-01", "2500000");
  const changes = () => Number((db.prepare("SELECT total_changes() AS changes").get() as { changes: number }).changes);
  /** Every Ledger table's rows, hashed: the whole stored state. */
  const state = () => {
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name LIKE 'ledger_%' ORDER BY name").all() as { name: string }[];
    const hash = createHash("sha256");
    for (const { name } of tables) hash.update(name).update(JSON.stringify(db.prepare(`SELECT * FROM "${name}" ORDER BY 1`).all()));
    return hash.digest("hex");
  };
  return { call, rpc, post, token, db, changes, state, es, ru };
}

const target = (fields: object) => ({ kind: "target", region: "ES", targetMinor: "600000", cushionMonths: null, deadline: null, contributionMinor: null, ...fields });

test("цели: две на одном счёте 5 000 € — распределено 3 000 и 1 500, нераспределено 500; больше остатка нельзя; повтор, архив, журнал", async t => {
  const { call, es, ru, changes } = await profile(t);
  assert.deepEqual(await call("goals.save", target({ id: "car", title: "Машина", account: es, deadline: "2027-06-30" })), { id: "car", version: 1, changed: true });
  assert.deepEqual(await call("goals.save", target({ id: "car", title: "Машина", account: es, deadline: "2027-06-30" })), { id: "car", version: 1, changed: false });
  // Alone on the account: the whole balance is the goal's; 1 000 € over 7 contributions — 142,86 → 150 €.
  let list = await call<GoalsListView>("goals.list");
  assert.deepEqual(list.goals.map(row => [row.id, row.savedMinor, row.contribution, row.state]), [["car", "500000", { minor: "15000", source: "computed" }, "on_track"]]);
  await call("goals.save", target({ id: "trip", title: "Отпуск", account: es, targetMinor: "200000" }));
  assert.deepEqual(await call("goals.allocate", { account: es, rows: [{ goal: "car", minor: "300000" }, { goal: "trip", minor: "150000" }] }), { changed: 2 });
  list = await call<GoalsListView>("goals.list");
  assert.deepEqual(list.goals.map(row => [row.id, row.currency, row.savedMinor, row.storage.unallocatedMinor]),
    [["car", "EUR", "300000", "50000"], ["trip", "EUR", "150000", "50000"]]);
  // 6 000 − 3 000 = 3 000 over 7 contributions (December–June): 428,57 → 430 €.
  assert.deepEqual(list.goals[0].contribution, { minor: "43000", source: "computed" });
  await assert.rejects(call("goals.allocate", { account: es, rows: [{ goal: "trip", minor: "250000" }] }),
    { code: "invalid", message: "Распределено 5 500,00 больше остатка счёта 5 000,00." });
  await assert.rejects(call("goals.save", target({ id: "dacha", title: "Дача", region: "RU", account: es })),
    { code: "invalid", message: "Счёт другого региона: Испания и Россия не смешиваются." });
  await assert.rejects(call("goals.save", target({ id: "x", title: "Без суммы", account: es, targetMinor: null })), { code: "invalid" });
  await call("goals.save", { id: "pillow", title: "Подушка", kind: "cushion", region: "RU", targetMinor: null, cushionMonths: 3, deadline: null,
    account: ru, contributionMinor: "1000000" });

  const quiet = changes();
  await call("goals.list", { includeArchived: true });
  await call("goals.history", { id: "car" });
  assert.equal(changes(), quiet);

  assert.deepEqual(await call("goals.archive", { id: "trip", archived: true }), { id: "trip", changed: true });
  assert.deepEqual(await call("goals.archive", { id: "trip", archived: true }), { id: "trip", changed: false });
  assert.deepEqual((await call<GoalsListView>("goals.list")).goals.map(row => row.id), ["car", "pillow"]);
  assert.deepEqual((await call<GoalsListView>("goals.list", { includeArchived: true })).goals.map(row => [row.id, row.archived]),
    [["car", false], ["pillow", false], ["trip", true]]);
  const history = await call<{ rows: { version: number; body: { allocatedMinor: string | null; archived: boolean } }[] }>("goals.history", { id: "trip" });
  assert.deepEqual(history.rows.map(row => [row.version, row.body.allocatedMinor, row.body.archived]), [[1, null, false], [2, "150000", false], [3, "150000", true]]);
});

test("прогноз: 12 месяцев, Испания в EUR и Россия в RUB отдельно; свободно = на счетах − накоплено; «что если» ничего не пишет", async t => {
  const { call, es, ru, state, changes, post, rpc, token } = await profile(t);
  const content = ["id,date,amount,currency,description",
    "i9,2026-09-25,3000.00,EUR,Transferencia cliente", "i10,2026-10-25,3000.00,EUR,Transferencia cliente", "i11,2026-11-25,3000.00,EUR,Transferencia cliente",
    "g11,2026-11-12,-450.00,EUR,Mercadona"].join("\n") + "\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id: es, format: "csv", content });
  await call("accounts.applyImport", { id: es, format: "csv", content, confirmation: preview.token });
  await call("goals.save", target({ id: "car", title: "Машина", account: es, deadline: "2027-06-30" }));
  await call("goals.allocate", { account: es, rows: [{ goal: "car", minor: "150000" }] });
  await call("goals.save", { id: "pillow", title: "Подушка", kind: "cushion", region: "RU", targetMinor: null, cushionMonths: 3, deadline: null,
    account: ru, contributionMinor: null });

  await call("forecast.view");
  const before = state();
  const quiet = changes();
  const view = await call<ForecastView>("forecast.view", { scenario: { region: "ES", income: { from: "2027-02", percent: -50, minor: null },
    oneOff: { month: "2027-03", minor: "100000", label: "Ремонт" }, goal: { id: "car", minor: "0" } } });
  await call<ForecastCardView>("forecast.card");
  assert.equal(changes(), quiet);
  assert.equal(state(), before);

  assert.deepEqual([view.months.length, view.months[0], view.months[11]], [12, "2026-12", "2027-11"]);
  const es12 = view.ES.base;
  assert.deepEqual([es12.currency, es12.opening.minor, es12.opening.lines], ["EUR", "350000",
    [{ label: "На счетах", minor: "500000" }, { label: "Накоплено в целях", minor: "-150000" }]]);
  // Income: the average of September–November, 3 000 €; the budget by the average spending (450 / 3 = 150 €).
  assert.deepEqual([es12.rows[1].incomeMinor, es12.rows[1].budgetMinor, es12.rows[1].budgetByAverage, es12.rows[1].goalsMinor],
    ["300000", "15000", true, "65000"]);
  assert.equal(view.ES.scenario!.rows[0].goalsMinor, "0");
  assert.equal(view.ES.scenario!.rows[3].oneOffMinor, "100000");
  // Russia: its own rubles only; the cushion has no budget to count from, so it holds nothing and all 25 000 ₽ are free;
  // no receipts in the data — «нет данных», never 0, and no balance claimed from that month.
  const ru12 = view.RU.base;
  assert.deepEqual([ru12.currency, ru12.opening.minor, ru12.rows[0].incomeMinor, ru12.rows[0].incomeMissing, ru12.rows[0].endMinor, ru12.incomeGap,
    view.RU.scenario], ["RUB", "2500000", null, true, null, "2026-12", null]);
  assert.ok(ru12.rows.every(row => row.sources.income.every(source => !source.label.includes("EUR"))));

  await post("/owner/revoke", token);
  await assert.rejects(rpc("forecast.view", { token }), { code: "forbidden", message: sessionRefusedMessage });
  await assert.rejects(rpc("goals.list", { token }), { code: "forbidden", message: sessionRefusedMessage });
});

test("общая декларация: анкета семьи, 2026 по умолчанию общая, выбор индивидуальной, 2025 (ст. 93) — общая недоступна", async t => {
  const { call, changes } = await profile(t);
  assert.deepEqual(await call("irpf.family"), { family: null, stored: false });
  // No questionnaire: individual, with an invitation; joint is refused until it is filled in.
  const before = await call<AnnualView>("irpf.annual", { year: 2026 });
  assert.deepEqual([before.filing.available, before.filing.selected, before.filing.reason], [false, "individual", "Общая подача: заполните анкету семьи."]);
  await assert.rejects(call("irpf.saveFiling", { year: 2026, filing: "joint" }), { code: "invalid", message: "Общая подача: заполните анкету семьи." });
  await assert.rejects(call("irpf.saveFiling", { year: 2030, filing: "joint" }), { code: "invalid", message: "Общая подача: заполните анкету семьи." });
  assert.equal(before.filing.chosen, false);
  const family = { marriedOn: "2025-05-10", spouseResident: true, spouseIncomeMinor: "0", children: [] };
  assert.deepEqual(await call("irpf.saveFamily", family), { family, changed: true });
  assert.deepEqual(await call("irpf.saveFamily", family), { family, changed: false });
  // A marriage from 2027: not open for 2026, with the reason; then the real questionnaire.
  await call("irpf.saveFamily", { ...family, marriedOn: "2027-02-01" });
  assert.equal((await call<AnnualView>("irpf.annual", { year: 2026 })).filing.reason, "По анкете на 31.12.2026 брака нет: общая подача не предлагается.");
  await call("irpf.saveFamily", { ...family, spouseResident: false });
  assert.equal((await call<AnnualView>("irpf.annual", { year: 2026 })).filing.reason, "По анкете супруг(а) не налоговый резидент Испании: общая подача не предлагается.");
  await call("irpf.saveFamily", family);
  const annual = await call<AnnualView>("irpf.annual", { year: 2026 });
  // Joint by default — not the owner's word yet: the screen says so.
  assert.deepEqual([annual.filing.available, annual.filing.selected, annual.filing.chosen, annual.filing.joint?.reductionMinor ?? null], [true, "joint", false, "0"]);
  const quiet = changes();
  await call("irpf.annual", { year: 2026 });
  await call("irpf.family");
  assert.equal(changes(), quiet);
  assert.deepEqual(await call("irpf.saveFiling", { year: 2026, filing: "individual" }), { year: 2026, filing: "individual", changed: true });
  assert.deepEqual(await call("irpf.saveFiling", { year: 2026, filing: "individual" }), { year: 2026, filing: "individual", changed: false });
  const chosen = await call<AnnualView>("irpf.annual", { year: 2026 });
  assert.deepEqual([chosen.filing.selected, chosen.filing.chosen], ["individual", true]);
  // Settings saved without the filing keep it.
  await call("irpf.saveSettings", { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review" });
  assert.equal((await call<{ filing?: string }>("irpf.settings", { year: 2026 })).filing, "individual");
  await assert.rejects(call("irpf.saveFiling", { year: 2025, filing: "joint" }),
    { code: "invalid", message: "Общая подача недоступна в годы режима ст. 93 LIRPF (2023–2025, модель 151) — ждёт бухгалтера." });
  await call("irpf.saveSettings", { year: 2027, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review", closed: true });
  await assert.rejects(call("irpf.saveFiling", { year: 2027, filing: "joint" }), { code: "invalid", message: "2027 год закрыт: вариант подачи не меняется." });
});

test("свободно в прогнозе: цель 6 000 € одна на счёте с 60 000 € → свободно 54 000 €; остаток упал ниже распределённого → не уходит в минус", async t => {
  const { call, db, es } = await profile(t);
  db.prepare("UPDATE ledger_account_balances SET minor='6000000' WHERE account=?").run(es);
  await call("goals.save", target({ id: "car", title: "Машина", account: es, deadline: "2027-06-30" }));
  const wide = await call<ForecastView>("forecast.view");
  assert.deepEqual([wide.ES.base.opening.minor, wide.ES.base.opening.lines], ["5400000",
    [{ label: "На счетах", minor: "6000000" }, { label: "Накоплено в целях", minor: "-600000" }]]);
  assert.equal((await call<GoalsListView>("goals.list")).goals[0].state, "reached");

  db.prepare("UPDATE ledger_account_balances SET minor='500000' WHERE account=?").run(es);
  await call("goals.save", target({ id: "trip", title: "Отпуск", account: es, targetMinor: "200000" }));
  await call("goals.allocate", { account: es, rows: [{ goal: "car", minor: "300000" }, { goal: "trip", minor: "150000" }] });
  db.prepare("UPDATE ledger_account_balances SET minor='100000' WHERE account=?").run(es);
  const short = await call<GoalsListView>("goals.list");
  assert.deepEqual(short.goals.map(row => [row.id, row.savedMinor, row.storage.over]), [["car", "66667", true], ["trip", "33333", true]]);
  const view = await call<ForecastView>("forecast.view");
  assert.deepEqual([view.ES.base.opening.minor, view.ES.base.firstDip], ["0", null]);
});
