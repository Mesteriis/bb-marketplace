// Fix 1 of the current-balance task through the sync: an unbound ZenMoney `checking` RUB with 6 302,47 becomes a Ledger
// account (RU, an incomplete card, bound), its balance «по ZenMoney»; a repeat creates nothing; debt and archive are not
// created, nor an account the owner called «чужой»; a read before the sync creates nothing. Synthetic data only.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { zenmoneyServer } from "./server-fixture.ts";

type View = { id: string; bank: string; country: string; kind: string; currencies: string[]; complete: boolean; origin: string };
type List = { accounts: View[]; balances: { accounts: { id: string; current: { source: string; minor: string }[] }[] }[];
  zenmoneyOnly: { zmAccount: string }[]; fromZenmoney: string[] };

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
  assert.ok((await s.list()).fromZenmoney.includes(created.id));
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
