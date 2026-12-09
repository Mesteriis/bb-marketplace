// Small slice 16, the owner's decision of 09.12.2026: a transfer ZenMoney already knows — both sides of one ZenMoney
// transfer, `<id>:out` and `<id>:in`, on two mapped accounts — is confirmed by the sync itself (scheduled or by hand),
// after the matching, by the same path as the owner's `accounts.confirmTransfer`. It stays proposed when the owner rejected
// it, when a side lies in a closed or filed period, when it is suggested on other grounds, when its sides of one currency
// differ in sum. The sync's answer and the ZenMoney journal name the count; a decided transfer says it was confirmed
// automatically. Reads and a start without a sync change nothing. Synthetic data only.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { tx } from "../zenmoney/fake.ts";
import { zenmoneyServer } from "../zenmoney/server-fixture.ts";

type Key = { account: string; id: string };
type Transfers = { suggested: { from: Key; to: Key; minor: string }[]; decided: { from: Key; to: Key; state: string; manual: boolean; automatic?: true }[] };
type Env = Awaited<ReturnType<typeof zenmoneyServer>>;

const eur = { incomeInstrument: 3, outcomeInstrument: 3 };
const transfer = (env: Env, n: string, date: string, amount: number, from = "zm-bbva", to = "zm-rev-eur", income = amount) =>
  env.zm.transaction({ ...eur, id: tx(n), date, income, outcome: amount, incomeAccount: to, outcomeAccount: from });

/** Mapped accounts; the transfers arrive with `zenmoney.map` (no confirmation there), as on the live base before this build. */
async function proposed(t: TestContext, history: (env: Env) => void) {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  history(env);
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
  await env.call("zenmoney.map", { zmAccount: "zm-rev-usd", account: env.accounts.revolut });
  return env;
}
const four = (env: Env) => {
  transfer(env, "1", "2026-11-05", 100);
  transfer(env, "2", "2026-11-06", 50);
  transfer(env, "3", "2026-11-07", 25);
  transfer(env, "4", "2026-11-08", 10, "zm-rev-eur", "zm-bbva");
  // An exchange: euros to dollars on Revolut, one ZenMoney transfer in two currencies (one by one it is confirmed today).
  env.zm.transaction({ id: tx("5"), date: "2026-11-09", outcome: 100, outcomeAccount: "zm-rev-eur", outcomeInstrument: 3,
    income: 110, incomeAccount: "zm-rev-usd", incomeInstrument: 1 });
};
const confirmedCount = (env: Env) => Number(env.db.prepare("SELECT count(*) AS n FROM ledger_account_transfers WHERE state='confirmed'").get()!.n);
const journal = (env: Env) => env.db.prepare("SELECT action, detail FROM ledger_zenmoney_journal WHERE action='confirmTransfers' ORDER BY sequence").all()
  .map(row => [row.action, JSON.parse(String(row.detail))]);

test("синхронизация подтверждает переводы одной операции ZenMoney: ответ и журнал называют число, у решённого видно «автоматически»; повтор — 0", async t => {
  const env = await proposed(t, four);
  // Proposed before the sync (the live base has them so after the update): reads and the start write nothing.
  assert.equal((await env.call<Transfers>("accounts.transfers")).suggested.length, 5);
  await env.call("zenmoney.view");
  assert.equal(confirmedCount(env), 0);

  const counts = await env.call<{ transfers?: number }>("zenmoney.sync");
  assert.equal(counts.transfers, 5);
  const after = await env.call<Transfers>("accounts.transfers");
  assert.deepEqual(after.suggested, []);
  assert.deepEqual(after.decided.map(row => [row.from.id, row.to.id, row.state, row.manual, row.automatic]).sort(), [1, 2, 3, 4, 5]
    .map(n => [`zm:${tx(String(n))}:out`, `zm:${tx(String(n))}:in`, "confirmed", false, true]));
  assert.deepEqual(journal(env), [["confirmTransfers", { count: 5 }]]);
  const view = await env.call<{ status: { lastTransfers: number } }>("zenmoney.view");
  assert.equal(view.status.lastTransfers, 5);

  assert.equal((await env.call<{ transfers?: number }>("zenmoney.sync")).transfers, 0);
  assert.equal(confirmedCount(env), 5);
  assert.equal(journal(env).length, 1);
  assert.equal((await env.call<{ status: { lastTransfers: number } }>("zenmoney.view")).status.lastTransfers, 0);
});

test("не подтверждаются и остаются предложенными: отклонённая владельцем пара; стороны одной валюты с разной суммой; пара не из одной операции ZenMoney", async t => {
  const env = await proposed(t, env => {
    transfer(env, "1", "2026-11-05", 100);
    transfer(env, "2", "2026-11-06", 50);
    // ZenMoney's fee inside the transfer: 100.00 out, 99.50 in, one currency.
    transfer(env, "3", "2026-11-07", 100, "zm-bbva", "zm-rev-eur", 99.5);
  });
  // A transfer only the statements show (no ZenMoney operation): suggested by its sums and days.
  const csv = async (id: string, line: string) => {
    const content = ["id,date,amount,currency,description", line].join("\n");
    const plan = await env.call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
    await env.call("accounts.applyImport", { id, format: "csv", content, confirmation: plan.token });
  };
  await csv(env.accounts.bbva, "s1,2026-11-20,-300.00,EUR,Traspaso propio");
  await csv(env.accounts.revolut, "s2,2026-11-20,300.00,EUR,Top-up");
  await env.call("accounts.rejectTransfer", { from: { account: env.accounts.bbva, id: `zm:${tx("2")}:out` },
    to: { account: env.accounts.revolut, id: `zm:${tx("2")}:in` } });
  assert.equal((await env.call<{ transfers?: number }>("zenmoney.sync")).transfers, 1);
  const after = await env.call<Transfers>("accounts.transfers");
  assert.deepEqual(after.suggested.map(row => [row.from.id, row.to.id]), [[`zm:${tx("3")}:out`, `zm:${tx("3")}:in`], ["s1", "s2"]]);
  assert.deepEqual(after.decided.map(row => [row.from.id, row.state, row.automatic ?? false]).sort(),
    [[`zm:${tx("1")}:out`, "confirmed", true], [`zm:${tx("2")}:out`, "rejected", false]]);
  // The next sync does not confirm the rejected pair again.
  assert.equal((await env.call<{ transfers?: number }>("zenmoney.sync")).transfers, 0);
});

test("закрытый и поданный квартал: перевод, сторона которого в нём, не подтверждается сам и остаётся предложенным; в открытом — подтверждается", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-10T10:00:00Z") });
  const env = await proposed(t, env => {
    transfer(env, "1", "2026-05-10", 30);
    transfer(env, "2", "2026-08-10", 20);
    transfer(env, "3", "2026-10-02", 10);
  });
  // II quarter filed (model 303 with nothing in it), III closed by the owner.
  const { recordFiling } = await import("../settlements/filing.ts");
  await recordFiling((method, input) => env.call(method, input ?? {}), "303", 2026, 2, "2026-07-15");
  const close = await env.call<{ token: string }>("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await env.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: close.token });
  assert.equal((await env.call<{ transfers?: number }>("zenmoney.sync")).transfers, 1);
  const after = await env.call<Transfers>("accounts.transfers");
  assert.deepEqual(after.suggested.map(row => row.from.id), [`zm:${tx("1")}:out`, `zm:${tx("2")}:out`]);
  assert.deepEqual(after.decided.map(row => [row.from.id, row.automatic]), [[`zm:${tx("3")}:out`, true]]);
  // One by one the owner confirms them as before (the gate does not stop a transfer between own accounts).
  await env.call("accounts.confirmTransfer", { from: after.suggested[0]!.from, to: after.suggested[0]!.to });
});

function generator(seed: number) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
}

// The property of the decision: what the sync confirms by itself is what the owner's one-by-one confirmations of the same
// pairs give, in any order — the transfers table (but the author, which tells «automatically» apart) and the answers of
// the calculations, byte for byte. Each stand puts its own ZenMoney behind the global fetch: the automatic stand finishes
// its sync before the other one is made.
const calculations = [["accounts.transfers", {}], ["personal.operations", {}], ["budget.month", { month: "2026-11" }],
  ["forecast.view", {}], ["cashflow.view", {}]] as const;
/** The stands' own account ids replaced by names; rows of one day listed by those ids are put in one order. */
function canonical(env: Env, value: unknown): string {
  const named = JSON.parse(JSON.stringify(value).replaceAll(env.accounts.bbva, "BBVA").replaceAll(env.accounts.revolut, "REVOLUT")
    .replaceAll(env.accounts.tbank, "TBANK").replaceAll(",\"automatic\":true", ""));
  const sorted = (item: unknown): unknown => Array.isArray(item) ? item.map(sorted).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    : item && typeof item === "object" ? Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, sorted(inner)])) : item;
  return JSON.stringify(sorted(named));
}
const table = (env: Env) => env.db.prepare(`SELECT from_account, from_id, to_account, to_id, state, manual, at
  FROM ledger_account_transfers ORDER BY from_account, from_id`).all().map(row => ({ ...row }));

test("свойство: автоматическое подтверждение = последовательность одиночных в случайном порядке (20 случайных историй)", { timeout: 300_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-20T10:00:00Z") });
  for (let seed = 1; seed <= 20; seed++) {
    const history = (env: Env) => {
      const random = generator(seed);
      const ends = ["zm-bbva", "zm-rev-eur"];
      const count = 2 + Math.floor(random() * 8);
      for (let n = 1; n <= count; n++) {
        const from = ends[Math.floor(random() * 2)]!;
        const to = from === "zm-bbva" ? "zm-rev-eur" : "zm-bbva";
        const amount = 1 + Math.floor(random() * 500);
        // Now and then a fee inside (sides differ): stays proposed in both stands.
        transfer(env, String(n), `2026-11-${String(1 + Math.floor(random() * 18)).padStart(2, "0")}`, amount, from, to, random() < 0.15 ? amount - 1 : amount);
      }
    };
    const rejectFirst = generator(seed + 1000)() < 0.3;
    const reject = async (env: Env) => {
      const first = (await env.call<Transfers>("accounts.transfers")).suggested[0];
      if (rejectFirst && first) await env.call("accounts.rejectTransfer", { from: first.from, to: first.to });
    };
    const auto = await proposed(t, history);
    await reject(auto);
    await auto.call("zenmoney.sync");
    const confirmed = (await auto.call<Transfers>("accounts.transfers")).decided.filter(row => row.state === "confirmed");
    const expected = [canonical(auto, table(auto))];
    for (const [method, input] of calculations) expected.push(canonical(auto, await auto.call(method, input)));

    const single = await proposed(t, history);
    await reject(single);
    const order = generator(seed + 2000);
    const map = (key: Key) => ({ account: key.account === auto.accounts.bbva ? single.accounts.bbva : single.accounts.revolut, id: key.id });
    for (const pair of [...confirmed].sort(() => order() - 0.5)) await single.call("accounts.confirmTransfer", { from: map(pair.from), to: map(pair.to) });
    const actual = [canonical(single, table(single))];
    for (const [method, input] of calculations) actual.push(canonical(single, await single.call(method, input)));
    ["таблица переводов", ...calculations.map(([method]) => method)].forEach((what, at) => assert.equal(actual[at], expected[at], `seed ${seed}: ${what}`));
  }
});

test("ZenMoney изменил и удалил сторону после автоматического подтверждения — как после подтверждения владельцем", async t => {
  const run = async (automatically: boolean) => {
    const env = await proposed(t, env => {
      transfer(env, "1", "2026-11-05", 100);
      transfer(env, "2", "2026-11-06", 50);
    });
    if (automatically) await env.call("zenmoney.sync");
    else for (const pair of (await env.call<Transfers>("accounts.transfers")).suggested) await env.call("accounts.confirmTransfer", { from: pair.from, to: pair.to });
    env.zm.change("transaction", tx("1"), { outcome: 120, income: 120 });
    env.zm.change("transaction", tx("2"), { deleted: true });
    await env.call("zenmoney.sync");
    const view = await env.call<{ decisions: { key: string; kind: string }[] }>("zenmoney.view");
    const transfers = await env.call<Transfers>("accounts.transfers");
    return { decisions: view.decisions.map(row => [row.key, row.kind]).sort(), state: canonical(env, { bbva: env.operations(env.accounts.bbva),
      revolut: env.operations(env.accounts.revolut), suggested: transfers.suggested, decided: transfers.decided.map(row => [row.from, row.to, row.state]) }) };
  };
  const auto = await run(true);
  const owner = await run(false);
  assert.deepEqual(auto, owner);
  // What it is today: the sides of a confirmed transfer are the owner's records — ZenMoney's change and deletion are questions.
  assert.deepEqual(auto.decisions, [[`${tx("1")}:in`, "changed"], [`${tx("1")}:out`, "changed"], [`${tx("2")}:in`, "deleted"], [`${tx("2")}:out`, "deleted"]]);
});

// Item 6 of the dispatch, the coordinator's probe: 10 ₽ from the card to the savings account on 03.12.2026. While the
// transfer is only proposed, its sides are ordinary operations — the +10 is in «Поступления» (what came this month), the
// −10 is spending without a category; confirmed (here by the sync), both leave the budget. The forecast's months take
// income from payslips or the average of three full months: this month's two sides do not change it.
test("перевод 10,00 ₽ с карты на накопительный счёт: до подтверждения — и поступление, и трата без категории; после — ни то, ни другое", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T10:00:00Z") });
  const env = await zenmoneyServer(t);
  const savings = await env.call<{ id: string }>("accounts.create", { bank: "Т-Банк копилка", country: "RU", purpose: "personal", kind: "savings", currencies: ["RUB"] });
  env.zm.account({ id: "zm-kop", title: "Копилка", type: "checking", instrument: 2, syncID: null, balance: 0 });
  await env.connect();
  await env.call("zenmoney.sync");
  env.zm.transaction({ id: tx("1"), date: "2026-12-03", income: 10, outcome: 10, incomeAccount: "zm-kop", outcomeAccount: "zm-tb", incomeInstrument: 2, outcomeInstrument: 2 });
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-tb", account: env.accounts.tbank });
  await env.call("zenmoney.map", { zmAccount: "zm-kop", account: savings.id });
  type Budget = { RU: { income: { actualMinor: string }; uncategorized: { minor: string; count: number }; spentMinor: string } };
  type Forecast = { RU: { base: { rows: { incomeMinor: string | null; budgetMinor: string }[] } } };
  const figures = async () => {
    const budget = await env.call<Budget>("budget.month", { month: "2026-12" });
    const forecast = (await env.call<Forecast>("forecast.view", {})).RU.base.rows[0]!;
    return [budget.RU.income.actualMinor, budget.RU.uncategorized, budget.RU.spentMinor, forecast.incomeMinor, forecast.budgetMinor];
  };
  assert.deepEqual(await figures(), ["1000", { minor: "1000", count: 1 }, "1000", null, "0"]);
  assert.equal((await env.call<{ transfers?: number }>("zenmoney.sync")).transfers, 1);
  assert.deepEqual(await figures(), ["0", { minor: "0", count: 0 }, "0", null, "0"]);
});
