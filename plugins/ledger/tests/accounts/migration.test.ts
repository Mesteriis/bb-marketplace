import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import plugin from "../../server.ts";
import { setup } from "../server/fixture.ts";
import { isolatePluginEnv } from "../support/plugin-env.ts";

const autonomo = { clientId: "client", contractId: "autonomo" };
const employment = { clientId: "employer", contractId: "employment" };
const accountTables = ["ledger_owner_accounts", "ledger_owner_account_journal", "ledger_account_balances", "ledger_account_transfers"];
const keyed = ["ledger_bank_operations", "ledger_bank_payments", "ledger_bank_non_invoice", "ledger_payroll_marks", "ledger_expense_marks"];

type Harness = Awaited<ReturnType<typeof setup>>["harness"];

async function connect(harness: Harness, bb: { storage: { database(): ReturnType<Awaited<ReturnType<typeof setup>>["bb"]["storage"]["database"]> } }) {
  const response = await harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}",
  });
  const { token } = await response.json() as { token: string };
  const call = (method: string, input: object = {}) => harness.behavior.callRpc(method, { token, ...input });
  return { harness, call, db: bb.storage.database() };
}

/** The plugin started again on the same storage, as after an update. */
async function restart(harness: Harness) {
  const end = isolatePluginEnv({ LEDGER_OWNER_VERIFIER_SHA256: createHash("sha256").update("A".repeat(43)).digest("hex") });
  try {
    let next: Parameters<typeof connect>[1] | undefined;
    const replaced = await harness.lifecycle.reload(async host => {
      next = host;
      await plugin(host);
    });
    return connect(replaced.harness, next!);
  } finally {
    end();
  }
}

async function start(t: TestContext) {
  const host = await setup(t);
  return connect(host.harness, host.bb);
}

test("миграция профиля 64effd78: счета договоров и операций становятся счетами владельца, связи и обзор на месте", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T10:00:00Z") });
  const first = await start(t);
  for (const row of [
    { kind: "business", id: "biz", name: "Синтетический предприниматель", bankName: "BBVA",
      iban: "ES91 2100 0418 4502 0005 1332", bic: "BBVAESMMXXX" },
    { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент" },
    { kind: "client", id: "employer", businessId: "biz", name: "Синтетический работодатель" },
    { kind: "contract", id: "autonomo", clientId: "client", reference: "A-1" },
    { kind: "contract", id: "employment", clientId: "employer", reference: "T-1" },
    { kind: "project", id: "project", clientId: "client", name: "Синтетический проект" },
  ]) await first.call("registry.add", row);
  await first.call("registry.setSettlement", { ...autonomo, contour: "autonomo", currency: "EUR", accountId: "BBVA autónomo" });
  await first.call("registry.setSettlement", { ...employment, contour: "employment", currency: "RUB", accountId: "Т-Банк •• 9692" });
  first.db.exec(`INSERT INTO ledger_bank_operations VALUES
    ('BBVA autónomo','in-nov','2026-11-05','400000','EUR','Поступление'),
    ('BBVA autónomo','out-nov','2026-11-12','-5000','EUR','Комиссия'),
    ('Т-Банк •• 9692','salary','2026-11-05','5950000','RUB','Зарплата'),
    ('legacy-pool','old','2025-03-01','10000','EUR','Прежний пул')`);
  await first.call("bank.accountNonInvoice", { ...autonomo, operation: { account: "BBVA autónomo", id: "in-nov" }, reason: "Синтетическое поступление" });
  first.db.prepare("INSERT INTO ledger_payroll_marks VALUES (?, ?, ?)").run("Т-Банк •• 9692", "salary", JSON.stringify({
    label: { kind: "salary", month: "2026-11" }, unlinked: [], selection: employment, author: "ledger-owner", recordedAt: "2026-12-01T10:00:00.000Z",
  }));
  await first.call("expense_save", { projectId: "project", id: "e1", supplier: "Поставщик", category: "other", date: "2026-11-12",
    minor: "5000", currency: "EUR", basis: "Проверка" });
  const overviewBefore = await first.call("workspace.overview", { ...autonomo, month: "2026-11" });
  const employmentBefore = await first.call("workspace.overview", { ...employment, month: "2026-11" });
  // The profile as 64effd78 left it: none of the owner-account tables.
  for (const table of accountTables) first.db.exec(`DROP TABLE IF EXISTS ${table}`);
  const dump = (db: typeof first.db) => keyed.map(table => db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all());
  const rowsBefore = dump(first.db);

  const second = await restart(first.harness);
  assert.deepEqual(dump(second.db), rowsBefore);
  const { accounts } = await second.call("accounts.list") as { accounts: Record<string, unknown>[] };
  assert.deepEqual(accounts.map(({ id, bank, country, purpose, businessId, kind, currencies, origin, mask, complete }) =>
    ({ id, bank, country, purpose, businessId, kind, currencies, origin, mask, complete })), [
    { id: "BBVA autónomo", bank: "BBVA", country: "ES", purpose: "business", businessId: "biz", kind: "current", currencies: ["EUR"],
      origin: "migrated", mask: "•• 1332", complete: true },
    { id: "legacy-pool", bank: "legacy-pool", country: "ES", purpose: "business", businessId: undefined, kind: "current",
      currencies: ["EUR"], origin: "migrated", mask: null, complete: false },
    { id: "Т-Банк •• 9692", bank: "Т-Банк •• 9692", country: "RU", purpose: "employment", businessId: "biz", kind: "current",
      currencies: ["RUB"], origin: "migrated", mask: null, complete: false },
  ]);
  assert.deepEqual(await second.call("workspace.overview", { ...autonomo, month: "2026-11" }), overviewBefore);
  assert.deepEqual(await second.call("workspace.overview", { ...employment, month: "2026-11" }), employmentBefore);
  // The legacy pool keeps its accounts, the reporting of a contract its own.
  assert.deepEqual((await second.call("workspace.reporting") as { accounts: string[] }).accounts, ["legacy-pool"]);
  assert.deepEqual((await second.call("workspace.reporting", autonomo) as { accounts: string[] }).accounts, ["BBVA autónomo"]);
  // A second start changes nothing.
  const third = await restart(second.harness);
  assert.equal((await third.call("accounts.list") as { accounts: unknown[] }).accounts.length, 3);
  assert.deepEqual(dump(third.db), rowsBefore);
});

test("миграция: счёт только из истории привязок заводится архивным, без остатков и выбора расчётного счёта", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T10:00:00Z") });
  const first = await start(t);
  for (const row of [
    { kind: "business", id: "biz", name: "Синтетический предприниматель" },
    { kind: "client", id: "employer", businessId: "biz", name: "Синтетический работодатель" },
    { kind: "contract", id: "employment", clientId: "employer", reference: "T-1" },
  ]) await first.call("registry.add", row);
  await first.call("registry.setSettlement", { ...employment, contour: "employment", currency: "RUB", accountId: "Сбербанк •• 6715" });
  await first.call("registry.setSettlement", { ...employment, contour: "employment", currency: "RUB", accountId: "Т-Банк •• 9692" });
  for (const table of accountTables) first.db.exec(`DROP TABLE IF EXISTS ${table}`);
  const second = await restart(first.harness);
  const { accounts, balances } = await second.call("accounts.list") as {
    accounts: Record<string, unknown>[]; balances: { accounts: { id: string }[] }[] };
  assert.deepEqual(accounts.map(({ id, closedOn, archived }) => ({ id, closedOn, archived })), [
    { id: "Т-Банк •• 9692", closedOn: undefined, archived: false },
    { id: "Сбербанк •• 6715", closedOn: "2026-12-02", archived: true },
  ]);
  assert.deepEqual(balances.flatMap(group => group.accounts.map(row => row.id)), ["Т-Банк •• 9692"]);
});

test("миграция маскирует номера карт в сохранённых описаниях один раз, id и сверенные операции не трогает", async t => {
  const first = await start(t);
  first.db.exec(`INSERT INTO ledger_bank_operations VALUES
    ('BBVA autónomo','bbva-card','2026-08-13','-1250','EUR','Pago con tarjeta · 4111111111111111 MERCHANT'),
    ('BBVA autónomo','bbva-sepa','2026-08-14','-2000','EUR','Adeudo SEPA · N 4111111111111111 SINTETICA HOLDING'),
    ('BBVA autónomo','bbva-liq','2026-08-15','90000','EUR','Transferencia · LIQ. OP. N 999999999999999'),
    ('BBVA autónomo','bbva-grouped','2026-08-16','1500','EUR','Devolución tarjeta 5500 0055 5555 5559')`);
  const second = await restart(first.harness);
  assert.deepEqual(second.db.prepare("SELECT id, description FROM ledger_bank_operations ORDER BY id").all(), [
    { id: "bbva-card", description: "Pago con tarjeta · •• 1111 MERCHANT" },
    { id: "bbva-grouped", description: "Devolución tarjeta •• 5559" },
    { id: "bbva-liq", description: "Transferencia · LIQ. OP. N 999999999999999" },
    { id: "bbva-sepa", description: "Adeudo SEPA · N 4111111111111111 SINTETICA HOLDING" },
  ]);
  const journal = () => second.db.prepare(`SELECT account, action, view FROM ledger_owner_account_journal
    WHERE action='maskCards'`).all();
  assert.deepEqual(journal(), [{ account: "BBVA autónomo", action: "maskCards", view: JSON.stringify({ operations: ["bbva-card", "bbva-grouped"] }) }]);
  const third = await restart(second.harness);
  assert.deepEqual(third.db.prepare("SELECT count(*) AS n FROM ledger_owner_account_journal WHERE action='maskCards'").all(), [{ n: 1 }]);
});

test("миграция: IBAN предпринимателя уходит в текущий расчётный счёт autónomo, даже если счёт договора менялся", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T10:00:00Z") });
  const first = await start(t);
  for (const row of [
    { kind: "business", id: "biz", name: "Синтетический предприниматель", bankName: "BBVA", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" },
    { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент" },
    { kind: "contract", id: "autonomo", clientId: "client", reference: "A-1" },
  ]) await first.call("registry.add", row);
  await first.call("registry.setSettlement", { ...autonomo, contour: "autonomo", currency: "EUR", accountId: "BBVA old" });
  await first.call("registry.setSettlement", { ...autonomo, contour: "autonomo", currency: "EUR", accountId: "BBVA autónomo" });
  first.db.exec("INSERT INTO ledger_bank_operations VALUES ('BBVA autónomo','in','2026-11-05','400000','EUR','Поступление')");
  for (const table of accountTables) first.db.exec(`DROP TABLE IF EXISTS ${table}`);
  const second = await restart(first.harness);
  const { accounts } = await second.call("accounts.list") as { accounts: Record<string, unknown>[] };
  assert.deepEqual(accounts.map(({ id, bank, mask, archived }) => ({ id, bank, mask, archived })), [
    { id: "BBVA autónomo", bank: "BBVA", mask: "•• 1332", archived: false },
    { id: "BBVA old", bank: "BBVA old", mask: null, archived: true },
  ]);
});
