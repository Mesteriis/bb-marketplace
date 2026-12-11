// Fix 1 of the current-balance task through the sync: an unbound ZenMoney `checking` RUB with 6 302,47 becomes a Ledger
// account (RU, an incomplete card, bound), its balance «по ZenMoney»; a repeat creates nothing; debt and archive are not
// created, nor an account the owner called «чужой»; a read before the sync creates nothing. Synthetic data only.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { zenmoneyServer } from "./server-fixture.ts";

type View = { id: string; bank: string; country: string; kind: string; currencies: string[]; complete: boolean; origin: string };
type List = { accounts: View[]; balances: { accounts: { id: string; current: { source: string; minor: string }[] }[] }[];
  zenmoneyOnly: { zmAccount: string }[]; fromZenmoney: { account: string; since: string | null }[] };

async function stand(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-11T10:00:00Z") });
  const env = await zenmoneyServer(t);
  env.zm.account({ id: "zm-kop", title: "Инвесткопилка", type: "checking", instrument: 2, syncID: null, balance: 6302.47 });
  env.zm.account({ id: "zm-debt", title: "Долги", type: "debt", instrument: 2, syncID: null, balance: -500 });
  env.zm.account({ id: "zm-old", title: "Старая карта", type: "ccard", instrument: 2, syncID: null, balance: 0, archive: true });
  await env.connect();
  const list = () => env.call<List>("accounts.list");
  const mapped = () => env.db.prepare("SELECT zm_account, account, currency FROM ledger_zenmoney_mappings ORDER BY zm_account").all() as
    { zm_account: string; account: string; currency: string }[];
  return { ...env, list, mapped };
}

test("checking RUB 6 302,47 — после синхронизации счёт RU, неполная карточка, привязка, остаток 6 302,47 «по ZenMoney»; повтор — без второго", async t => {
  const s = await stand(t);
  const before = (await s.list()).accounts.length;
  // A read before the sync creates nothing.
  assert.equal((await s.list()).accounts.length, before);
  assert.deepEqual(s.mapped(), []);
  const counts = await s.call<{ accounts?: string[] }>("zenmoney.sync");
  const created = (await s.list()).accounts.find(row => row.bank === "Инвесткопилка")!;
  assert.deepEqual({ country: created.country, kind: created.kind, currencies: created.currencies, complete: created.complete, origin: created.origin },
    { country: "RU", kind: "current", currencies: ["RUB"], complete: false, origin: "migrated" });
  assert.ok(s.mapped().some(row => row.zm_account === "zm-kop" && row.account === created.id && row.currency === "RUB"));
  const current = (await s.list()).balances.flatMap(group => group.accounts).find(row => row.id === created.id)!.current;
  assert.deepEqual(current.map(row => [row.source, row.minor]), [["zenmoney", "630247"]]);
  assert.ok(counts.accounts?.includes("Инвесткопилка"));
  assert.ok((await s.list()).fromZenmoney.some(row => row.account === created.id));
  // The journal names it.
  assert.equal((s.db.prepare("SELECT count(*) AS n FROM ledger_zenmoney_journal WHERE action='createAccount' AND json_extract(detail, '$.zmAccount')='zm-kop'").get() as { n: number }).n, 1);
  // Debt and archive: not created, not shown apart.
  const banks = (await s.list()).accounts.map(row => row.bank);
  assert.ok(!banks.includes("Долги") && !banks.includes("Старая карта"));
  // The cash «Кошелёк» is never made (review of the slice): it stays apart.
  assert.deepEqual((await s.list()).zenmoneyOnly.map(row => row.zmAccount), ["zm-cash"]);
  // A repeat: nothing new.
  const count = (await s.list()).accounts.length;
  const again = await s.call<{ accounts?: string[] }>("zenmoney.sync");
  assert.deepEqual([(await s.list()).accounts.length, again.accounts ?? []], [count, []]);
  // Unbound by the owner: never created again; the account Ledger made matches it — a suggestion to bind, not «only in ZenMoney».
  await s.call("zenmoney.map", { zmAccount: "zm-kop", account: null });
  await s.call("zenmoney.sync");
  assert.equal((await s.list()).accounts.length, count);
  assert.deepEqual((await s.list()).zenmoneyOnly.map(row => row.zmAccount), ["zm-cash"]);
  const view = await s.call<{ accounts: { id: string; suggestion: string | null }[] }>("zenmoney.view");
  assert.equal(view.accounts.find(row => row.id === "zm-kop")?.suggestion, created.id);
});

test("ответ «чужой счёт» — счёт не создаётся и не привязывается, показан отдельно", async t => {
  const s = await stand(t);
  await s.call("zenmoney.answerOutside", { zmAccount: "zm-kop", answer: "foreign" }).catch(() => undefined);
  // The answer needs the account known first: a sync brings it — with the answer given before the sync below.
  s.db.prepare("INSERT OR REPLACE INTO ledger_zenmoney_outside (zm_account, answer, at, actor) VALUES ('zm-kop', 'foreign', '2026-12-11T09:00:00.000Z', 'owner')").run();
  await s.call("zenmoney.sync");
  assert.ok(!(await s.list()).accounts.some(row => row.bank === "Инвесткопилка"));
  assert.ok(!s.mapped().some(row => row.zm_account === "zm-kop"));
  assert.ok((await s.list()).zenmoneyOnly.some(row => row.zmAccount === "zm-kop"));
});

// Review of the slice, item 2: a ZenMoney cash account is never made or bound — the wallet Ledger keeps by counts and
// withdrawals stays as it is; the money from it asks «чей это счёт» (small slice 20).
test("ревью: cash RUB с тремя операциями — счетов и привязок столько же, вопрос открыт, кошелёк и его пересчёт без изменений", async t => {
  const s = await stand(t);
  const wallet = await s.call<{ id: string }>("accounts.create", { bank: "Наличные RUB", country: "RU", purpose: "personal", kind: "cash", currencies: ["RUB"] });
  s.db.prepare("INSERT INTO ledger_account_balances (account, currency, product, on_date, minor) VALUES (?, 'RUB', 'cash', '2026-12-01', '500000')").run(wallet.id);
  s.zm.account({ id: "zm-cash-rub", title: "Наличные", type: "cash", instrument: 2, syncID: null, balance: 3700 });
  await s.call("zenmoney.sync");
  await s.call("zenmoney.map", { zmAccount: "zm-tb", account: s.accounts.tbank });
  const accounts = (await s.list()).accounts.length;
  const mappings = s.mapped().length;
  const walletRow = () => s.db.prepare("SELECT on_date, minor FROM ledger_account_balances WHERE account=?").all(wallet.id).map(row => ({ ...row }));
  const before = walletRow();
  const base = { incomeInstrument: 2, outcomeInstrument: 2 };
  s.zm.transaction({ ...base, id: "00000000-0000-4000-8000-000000000071", date: "2026-12-05", income: 1000, outcome: 1000, incomeAccount: "zm-cash-rub", outcomeAccount: "zm-tb" });
  s.zm.transaction({ ...base, id: "00000000-0000-4000-8000-000000000072", date: "2026-12-06", income: 0, outcome: 300, incomeAccount: "zm-cash-rub", outcomeAccount: "zm-cash-rub", payee: "Рынок" });
  s.zm.transaction({ ...base, id: "00000000-0000-4000-8000-000000000073", date: "2026-12-07", income: 0, outcome: 200, incomeAccount: "zm-cash-rub", outcomeAccount: "zm-cash-rub", payee: "Кафе" });
  await s.call("zenmoney.sync");
  assert.deepEqual([(await s.list()).accounts.length, s.mapped().length], [accounts, mappings]);
  assert.ok(!s.mapped().some(row => row.zm_account === "zm-cash-rub"));
  const view = await s.call<{ decisions: { key: string; kind: string }[] }>("zenmoney.view");
  assert.ok(view.decisions.some(row => row.key === "outside:zm-cash-rub" && row.kind === "outside"));
  assert.deepEqual(walletRow(), before);
  assert.equal((s.db.prepare("SELECT count(*) AS n FROM ledger_bank_operations WHERE account=?").get(wallet.id) as { n: number }).n, 0);
  assert.ok((await s.list()).zenmoneyOnly.some(row => row.zmAccount === "zm-cash-rub"));
});

// Review of the slice, item 3: nothing is recounted silently — an account the sync makes takes ZenMoney's operations from
// the day it is made on; earlier ones stay in ZenMoney (not in «Личные финансы», the budget or past months). Its balance is
// right anyway: without a statement it is ZenMoney's. The screen says «операции учитываются с …».
test("ревью: автосозданный счёт — операции только с дня создания (11.12.2026); прошлые не переносятся; строка «операции учитываются с 11.12.2026»", async t => {
  const s = await stand(t);
  const on = { incomeAccount: "zm-kop", outcomeAccount: "zm-kop", incomeInstrument: 2, outcomeInstrument: 2 };
  s.zm.transaction({ ...on, id: "00000000-0000-4000-8000-000000000081", date: "2026-11-20", income: 0, outcome: 1500, payee: "Ноябрь" });
  s.zm.transaction({ ...on, id: "00000000-0000-4000-8000-000000000082", date: "2026-12-10", income: 0, outcome: 700, payee: "Вчера" });
  s.zm.transaction({ ...on, id: "00000000-0000-4000-8000-000000000083", date: "2026-12-11", income: 0, outcome: 250, payee: "Сегодня" });
  await s.call("zenmoney.sync");
  const created = (await s.list()).accounts.find(row => row.bank === "Инвесткопилка")!;
  const ops = s.db.prepare("SELECT date, minor FROM ledger_bank_operations WHERE account=? ORDER BY date").all(created.id).map(row => ({ ...row }));
  assert.deepEqual(ops, [{ date: "2026-12-11", minor: "-25000" }]);
  assert.deepEqual((await s.list()).fromZenmoney, [{ account: created.id, since: "2026-12-11" }]);
  // Its balance: ZenMoney's, whatever came before.
  const current = (await s.list()).balances.flatMap(group => group.accounts).find(row => row.id === created.id)!.current;
  assert.deepEqual(current.map(row => [row.source, row.minor]), [["zenmoney", "630247"]]);
  // A later sync keeps the rule; the owner's own binding (the existing way) takes the whole history as before.
  await s.call("zenmoney.sync");
  assert.equal((s.db.prepare("SELECT count(*) AS n FROM ledger_bank_operations WHERE account=?").get(created.id) as { n: number }).n, 1);
  await s.call("zenmoney.map", { zmAccount: "zm-kop", account: null });
  await s.call("zenmoney.map", { zmAccount: "zm-kop", account: created.id });
  assert.equal((s.db.prepare("SELECT count(*) AS n FROM ledger_bank_operations WHERE account=?").get(created.id) as { n: number }).n, 3);
});

// Item 3, an account answered «свои деньги» before it is made: its earlier transfers stay counted as they were — the
// budget's and «Личные финансы» past months are equal to the cent, nothing of past dates lands on the new account.
test("ревью: счёт с ответом «свои деньги» создаётся без прошлой истории; перевод 1 000,00 и суммы прошлых месяцев те же до копейки", async t => {
  const s = await stand(t);
  // The account is archived in ZenMoney at first (so the sync leaves it), the owner answers «свои деньги» and applies it.
  s.zm.change("account", "zm-kop", { archive: true });
  await s.call("zenmoney.sync");
  await s.call("zenmoney.map", { zmAccount: "zm-bbva", account: s.accounts.bbva });
  s.zm.transaction({ id: "00000000-0000-4000-8000-000000000091", date: "2026-11-10", income: 1000, outcome: 1000, incomeAccount: "zm-kop",
    outcomeAccount: "zm-bbva", incomeInstrument: 2, outcomeInstrument: 3 });
  await s.call("zenmoney.sync");
  await s.call("zenmoney.answerOutside", { zmAccount: "zm-kop", answer: "own" });
  const preview = await s.call<{ token: string; operations: number }>("zenmoney.previewOutside", { zmAccount: "zm-kop" });
  assert.equal(preview.operations, 1);
  await s.call("zenmoney.applyOutside", { zmAccount: "zm-kop", confirmation: preview.token });
  // The budget of November and the operations' rows (the list of accounts to filter by gains the new one — not a figure).
  const figures = async () => JSON.stringify(await Promise.all([s.call("budget.month", { month: "2026-11" }),
    s.call<{ rows: unknown[] }>("personal.operations", {}).then(view => view.rows)]));
  const sphere = async () => (await s.call<{ rows: { id: string; sphere: string }[] }>("personal.operations", { account: s.accounts.bbva })).rows
    .find(row => row.id === "zm:00000000-0000-4000-8000-000000000091:out")?.sphere;
  assert.equal(await sphere(), "transfer");
  const before = await figures();
  // Unarchived in ZenMoney: the next sync makes it.
  s.zm.change("account", "zm-kop", { archive: false });
  await s.call("zenmoney.sync");
  const created = (await s.list()).accounts.find(row => row.bank === "Инвесткопилка")!;
  assert.equal((s.db.prepare("SELECT count(*) AS n FROM ledger_bank_operations WHERE account=?").get(created.id) as { n: number }).n, 0);
  assert.equal(await sphere(), "transfer");
  assert.equal(await figures(), before);
});

// The owner's own unbinding is the owner's decision too: the sync never makes an account for a ZenMoney account the owner
// unbound (bound by hand before, then «Не сопоставлен»), and its operations already taken over stay where they are.
test("ревью: счёт ZenMoney, который владелец сам отвязал, синхронизация не создаёт; прежние операции остаются", async t => {
  const s = await stand(t);
  await s.call("zenmoney.sync");
  await s.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: s.accounts.revolut });
  s.zm.transaction({ id: "00000000-0000-4000-8000-000000000095", date: "2026-11-03", income: 0, outcome: 5, incomeAccount: "zm-rev-eur", outcomeAccount: "zm-rev-eur",
    incomeInstrument: 3, outcomeInstrument: 3, payee: "Uno" });
  await s.call("zenmoney.sync");
  await s.call("accounts.close", { id: s.accounts.revolut, closedOn: "2026-11-10" });
  await s.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: null });
  await s.call("zenmoney.sync");
  // (Revolut USD, matching no open Ledger account any more, is made by the rule — not the one the owner unbound.)
  assert.ok(!(await s.list()).accounts.some(row => row.bank === "Revolut EUR"));
  assert.ok(!s.mapped().some(row => row.zm_account === "zm-rev-eur"));
  assert.deepEqual(s.db.prepare("SELECT id FROM ledger_bank_operations WHERE account=?").all(s.accounts.revolut).map(row => (row as { id: string }).id),
    ["zm:00000000-0000-4000-8000-000000000095"]);
});
