// Small slice 13, item 3: a ZenMoney operation on a day the statement already covers (the account has statement rows more
// than the window — seven days — later) and without a pair is not created silently: a question «в выписке нет» with
// «создать» and «не брать». Later than the statement's last day plus the window, it is created as before. Statement rows
// are the account's operations ZenMoney did not make (`zm:…`) on an account that is not a cash wallet. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tx } from "./fake.ts";
import { zenmoneyServer } from "./server-fixture.ts";

const base = { income: 0, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3 };
type Counts = { created: number; linked: number; decisions: number };
type Decision = { key: string; kind: string; planned: { id: string; date: string; minor: string } | null; candidates: unknown[]; reason: string | null };

async function stand(t: import("node:test").TestContext) {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  // The statement covers the account up to 20.11.2026.
  const content = ["id,date,amount,currency,description", "r1,2026-11-01,-3.00,EUR,KIOSKO UNO", "r2,2026-11-20,-4.00,EUR,KIOSKO DOS"].join("\n");
  const plan = await env.call<{ token: string }>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content });
  await env.call("accounts.applyImport", { id: env.accounts.bbva, format: "csv", content, confirmation: plan.token });
  return env;
}

test("в выписке нет: день покрыт выпиской (позже больше чем на 7 дней) — вопрос, не создание; 13.11 и позже — создаётся", async t => {
  const env = await stand(t);
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 7.77, payee: "Farmacia" });
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-11-12", outcome: 5.55, payee: "Panaderia" });
  env.zm.transaction({ ...base, id: tx("3"), date: "2026-11-13", outcome: 6.66, payee: "Fruteria" });
  env.zm.transaction({ ...base, id: tx("4"), date: "2026-11-25", outcome: 8.88, payee: "Libreria" });
  const counts = await env.call<Counts>("zenmoney.sync");
  // Was: created 4 — two of them on days the statement already covered, without a statement row.
  assert.deepEqual([counts.created, counts.linked, counts.decisions], [2, 0, 2]);
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), ["r1", `zm:${tx("3")}`, "r2", `zm:${tx("4")}`]);
  const { decisions } = await env.call<{ decisions: Decision[] }>("zenmoney.view");
  assert.deepEqual(decisions.map(row => [row.key, row.kind, row.planned?.date, row.candidates.length, row.reason]), [
    [tx("1"), "missing", "2026-11-03", 0, "в выписке за этот день операции нет"],
    [tx("2"), "missing", "2026-11-12", 0, "в выписке за этот день операции нет"],
  ]);
});

test("проверка 1, п. 4: три покупки и две проводки +2 в покрытом выпиской периоде — две связи и «дубль?», не «в выписке нет»", async t => {
  const env = await stand(t);
  const content = ["id,date,amount,currency,description", "p3,2026-11-05,-2.40,EUR,TMB Metro Barcelona", "p4,2026-11-06,-2.40,EUR,TMB Metro Barcelona"].join("\n");
  const plan = await env.call<{ token: string }>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content });
  await env.call("accounts.applyImport", { id: env.accounts.bbva, format: "csv", content, confirmation: plan.token });
  for (const [n, date] of [["1", "2026-11-03"], ["2", "2026-11-04"], ["3", "2026-11-05"]]) env.zm.transaction({ ...base, id: tx(n), date, outcome: 2.4, payee: "TMB" });
  const counts = await env.call<Counts>("zenmoney.sync");
  assert.deepEqual([counts.created, counts.linked, counts.decisions], [0, 2, 1]);
  const { decisions } = await env.call<{ decisions: Decision[] }>("zenmoney.view");
  // Was: «в выписке нет» for the first purchase — its posting was taken by a later one; «Создать» would make a duplicate.
  assert.deepEqual(decisions.map(row => [row.key, row.kind, row.candidates.length]), [[tx("1"), "duplicate", 2]]);
});

test("в выписке нет: «создать» — операция ZenMoney в Ledger; «не брать» — её нет и при следующей синхронизации вопрос не возвращается", async t => {
  const env = await stand(t);
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 7.77, payee: "Farmacia" });
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-11-04", outcome: 9.99, payee: "Optica" });
  await env.call("zenmoney.sync");
  await env.call("zenmoney.resolve", { key: tx("1"), action: "separate" });
  await env.call("zenmoney.resolve", { key: tx("2"), action: "dismiss" });
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), ["r1", `zm:${tx("1")}`, "r2"]);
  const again = await env.call<Counts>("zenmoney.sync");
  assert.deepEqual([again.created, again.decisions], [0, 0]);
  assert.deepEqual((await env.call<{ decisions: Decision[] }>("zenmoney.view")).decisions, []);
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), ["r1", `zm:${tx("1")}`, "r2"]);
});

// Tails, money 3 (`apply.ts:577`): «Создать» first asks ZenMoney what changed — an operation deleted there since the last
// sync is not created (before: created from the stored copy and deleted by the next sync).
test("в выписке нет: операцию удалили в ZenMoney после синхронизации — «создать» её не создаёт, вопрос снят", async t => {
  const env = await stand(t);
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 7.77, payee: "Farmacia" });
  await env.call("zenmoney.sync");
  env.zm.remove("transaction", tx("1"));
  await assert.rejects(env.call("zenmoney.resolve", { key: tx("1"), action: "separate" }),
    { code: "not_found", message: "Решение уже принято или больше не нужно." });
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), ["r1", "r2"]);
  assert.deepEqual((await env.call<{ decisions: Decision[] }>("zenmoney.view")).decisions, []);
  const created = env.db.prepare("SELECT count(*) AS n FROM ledger_zenmoney_links WHERE key=?").get(tx("1")) as { n: number };
  assert.equal(Number(created.n), 0);
});
