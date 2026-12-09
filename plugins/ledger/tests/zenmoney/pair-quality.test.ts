// Small slice 17: the quality of ZenMoney's pairs with statement rows. (1) The bank's own text ZenMoney keeps
// (`originalPayee`) arrives in the diff, is stored, and a statement row is compared with it. (2) The second guard: in a
// group of one sum, a pair without alike descriptions is set only when the competing operations' categories (ZenMoney tags)
// are the same — otherwise the owner is asked. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDiff } from "../../src/core/zenmoney/api.ts";
import { pairStatements, type ZenmoneySide } from "../../src/core/zenmoney/match.ts";
import { planTransaction } from "../../src/core/zenmoney/plan.ts";
import { tx } from "./fake.ts";
import { zenmoneyServer } from "./server-fixture.ts";

const base = { changed: 1, deleted: false, hold: false, date: "2026-11-20", income: 0, outcome: 42.5, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva",
  incomeInstrument: 3, outcomeInstrument: 3, opIncome: null, opIncomeInstrument: null, opOutcome: null, opOutcomeInstrument: null, tag: null, comment: null };

test("п. 1: originalPayee приходит в diff и сохраняется", async t => {
  const parsed = parseDiff({ serverTimestamp: 1, transaction: [{ ...base, id: tx("1"), payee: "Продукты", originalPayee: "MERCADONA SINTESIS 1234" }] });
  assert.equal(parsed!.diff.transaction![0]!.originalPayee, "MERCADONA SINTESIS 1234");
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T10:00:00Z") });
  const env = await zenmoneyServer(t);
  env.zm.transaction({ id: tx("2"), date: "2026-11-20", outcome: 42.5, outcomeAccount: "zm-bbva", outcomeInstrument: 3, income: 0, incomeAccount: "zm-bbva", incomeInstrument: 3, payee: "Продукты", originalPayee: "MERCADONA SINTESIS 1234" });
  await env.connect();
  await env.call("zenmoney.sync");
  const stored = env.db.prepare("SELECT body FROM ledger_zenmoney_transactions WHERE id=?").get(tx("2")) as { body: string };
  assert.equal(JSON.parse(stored.body).originalPayee, "MERCADONA SINTESIS 1234");
});

test("п. 1: строка выписки сравнивается с originalPayee — пара по тексту банка, хотя payee по-русски", () => {
  const plan = planTransaction({ ...base, id: tx("3"), payee: "Продукты", originalPayee: "MERCADONA SINTESIS 1234" },
    { instruments: new Map([[3, "EUR"]]), accounts: new Map([["zm-bbva", { type: "ccard", instrument: 3 }]]), mapping: new Map([["zm-bbva", "acct-bbva"]]) });
  assert.equal(plan.kind, "ops");
  const op = plan.kind === "ops" ? plan.ops[0]! : null!;
  assert.equal(op.match, "Продукты · MERCADONA SINTESIS 1234");
  // A hand-kept account (no syncID): only alike descriptions pair; two rows of the sum, the bank's text tells them apart.
  const rows = [
    { id: "s1", date: "2026-11-21", minor: "-4250", currency: "EUR", description: "Pago con tarjeta · MERCADONA SINTESIS 1234" },
    { id: "s2", date: "2026-11-21", minor: "-4250", currency: "EUR", description: "Pago con tarjeta · FARMACIA SINTETICA" },
  ];
  const { pairs, doubts } = pairStatements([{ key: op.key, date: op.date, minor: op.minor, currency: op.currency, text: op.match }], rows);
  assert.deepEqual([...pairs], [[tx("3"), "s1"]]);
  assert.deepEqual([...doubts], []);
  // Without the bank's text the same operation is a question.
  const bare = pairStatements([{ key: op.key, date: op.date, minor: op.minor, currency: op.currency, text: "Продукты" }], rows);
  assert.deepEqual([[...bare.pairs], [...bare.doubts]], [[], [[tx("3"), ["s1", "s2"]]]]);
});

const side = (key: string, date: string, text: string, tags: string[]): ZenmoneySide => ({ key, date, minor: "-49900", currency: "RUB", text, synced: true, tags });
const row = (id: string, date: string) => ({ id, date, minor: "-49900", currency: "RUB", description: "Card payment RU" });

test("п. 2, по дню: две операции одной суммы в один день, строки читаются одинаково — категории разные: вопрос; одинаковые: пары", () => {
  const rows = [row("r1", "2026-11-05"), row("r2", "2026-11-05")];
  const differ = pairStatements([side("a", "2026-11-05", "Пятёрочка", ["groceries"]), side("b", "2026-11-05", "Аптека Ригла", ["pharmacy"])], rows);
  assert.deepEqual([[...differ.pairs], [...differ.doubts].map(([key, ids]) => [key, ids])], [[], [["a", ["r1", "r2"]], ["b", ["r1", "r2"]]]]);
  const same = pairStatements([side("a", "2026-11-05", "Пятёрочка", ["groceries"]), side("b", "2026-11-05", "Перекрёсток", ["groceries"])], rows);
  assert.deepEqual([...same.pairs].sort(), [["a", "r1"], ["b", "r2"]]);
});

test("п. 2, по выравниванию: дни не совпадают, пары без похожих описаний — категории разные: вопрос; одинаковые: пары", () => {
  const rows = [row("r1", "2026-11-06"), row("r2", "2026-11-07")];
  const differ = pairStatements([side("a", "2026-11-05", "Пятёрочка", ["groceries"]), side("b", "2026-11-06", "Аптека Ригла", ["pharmacy"])], rows);
  assert.deepEqual([...differ.pairs], []);
  assert.deepEqual([...differ.doubts.keys()].sort(), ["a", "b"]);
  const same = pairStatements([side("a", "2026-11-05", "Пятёрочка", ["groceries"]), side("b", "2026-11-06", "Перекрёсток", ["groceries"])], rows);
  assert.deepEqual([...same.pairs].sort(), [["a", "r1"], ["b", "r2"]]);
});

test("п. 2: похожие описания ставят пару и при разных категориях; одна операция с одной строкой — без стража", () => {
  const rows = [{ ...row("r1", "2026-11-05"), description: "PYATEROCHKA 1452 MOSCOW RU" }, { ...row("r2", "2026-11-05"), description: "APTEKA RIGLA MOSCOW RU" }];
  const named = pairStatements([side("a", "2026-11-05", "Пятёрочка · PYATEROCHKA 1452", ["groceries"]), side("b", "2026-11-05", "Аптека · APTEKA RIGLA", ["pharmacy"])], rows);
  assert.deepEqual([...named.pairs].sort(), [["a", "r1"], ["b", "r2"]]);
  const alone = pairStatements([side("a", "2026-11-05", "Пятёрочка", ["groceries"])], [row("r1", "2026-11-05")]);
  assert.deepEqual([...alone.pairs], [["a", "r1"]]);
});

test("п. 2 через сервер: две покупки одной суммы в один день на синхронизируемом BBVA, банк пишет «Card payment», теги разные — два вопроса; одинаковые — две связи", async t => {
  for (const [tags, expected] of [[["t-groceries", "t-pharmacy"], [0, 0, 2]], [["t-groceries", "t-groceries"], [0, 2, 0]]] as const) {
    try {
      t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T10:00:00Z") });
    } catch {
      t.mock.timers.setTime(Date.parse("2026-12-09T10:00:00Z"));
    }
    const env = await zenmoneyServer(t);
    await env.connect();
    await env.call("zenmoney.sync");
    await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
    const content = ["id,date,amount,currency,description", "b1,2026-11-05,-4.99,EUR,Card payment", "b2,2026-11-05,-4.99,EUR,Card payment"].join("\n");
    const plan = await env.call<{ token: string }>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content });
    await env.call("accounts.applyImport", { id: env.accounts.bbva, format: "csv", content, confirmation: plan.token });
    const buy = { outcome: 4.99, income: 0, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3, date: "2026-11-05" };
    env.zm.transaction({ ...buy, id: tx("11"), payee: "Mercadona", tag: [tags[0]] });
    env.zm.transaction({ ...buy, id: tx("12"), payee: "Farmacia Sintética", tag: [tags[1]] });
    const counts = await env.call<{ created: number; linked: number; decisions: number }>("zenmoney.sync");
    assert.deepEqual([counts.created, counts.linked, counts.decisions], expected);
  }
});

// Review of small slice 17, item 1: the guard dropped the named competitor's weak edges in the alignment, and the nameless
// operation's pair became the only one though the categories differ. Its competitor's weak edges still compete: a question
// for both, as on 2d431b07.
test("проверка 17, п. 1: безымянная «Оплата 05.11» (g) и «Аптека Ригла» (p), строки «Card payment RU» 05.11 и 09.11 — вопрос по обеим", () => {
  const nameless = { ...side("a", "2026-11-05", "Оплата 05.11", ["g"]) };
  const named = side("b", "2026-11-05", "Аптека Ригла", ["p"]);
  const result = pairStatements([nameless, named], [row("r1", "2026-11-05"), row("r2", "2026-11-09")]);
  assert.deepEqual([...result.pairs], []);
  // As 2d431b07 answers it: both operations ask about both rows.
  assert.deepEqual([...result.doubts].map(([key, ids]) => [key, ids]).sort(), [["a", ["r1", "r2"]], ["b", ["r1", "r2"]]]);
});

// Review of small slice 17, item 3: tags compared as a set — the same tags in another order are one category.
test("проверка 17, п. 3: те же теги в другом порядке — одна категория, пары по дню", () => {
  const rows = [row("r1", "2026-11-05"), row("r2", "2026-11-05")];
  const same = pairStatements([side("a", "2026-11-05", "Пятёрочка", ["groceries", "food"]), side("b", "2026-11-05", "Перекрёсток", ["food", "groceries"])], rows);
  assert.deepEqual([...same.pairs].sort(), [["a", "r1"], ["b", "r2"]]);
});

// Review of small slice 17, item 2: the path «statement after the operations» (`apply.ts`, statement rows matched with the
// operations ZenMoney brought before) passes the tags too.
test("проверка 17, п. 2 через сервер: покупки с разными тегами пришли синхронизацией, выписка с двумя «Card payment» импортирована позже — 2 вопроса", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T10:00:00Z") });
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  const buy = { outcome: 4.99, income: 0, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3, date: "2026-11-05" };
  env.zm.transaction({ ...buy, id: tx("21"), payee: "Mercadona", tag: ["t-groceries"] });
  env.zm.transaction({ ...buy, id: tx("22"), payee: "Farmacia Sintética", tag: ["t-pharmacy"] });
  const synced = await env.call<{ created: number; linked: number; decisions: number }>("zenmoney.sync");
  assert.deepEqual([synced.created, synced.linked, synced.decisions], [2, 0, 0]);
  const content = ["id,date,amount,currency,description", "b1,2026-11-05,-4.99,EUR,Card payment", "b2,2026-11-05,-4.99,EUR,Card payment"].join("\n");
  const plan = await env.call<any>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content });
  await env.call("accounts.applyImport", { id: env.accounts.bbva, format: "csv", content, confirmation: plan.token });
  const view = await env.call<{ decisions: { kind: string }[] }>("zenmoney.view");
  assert.equal(view.decisions.length, 2);
  // Neither row went in as a pair of an operation: both wait for the owner.
  assert.equal(env.db.prepare("SELECT count(*) AS n FROM ledger_zenmoney_twins").get()!.n, 0);
});
