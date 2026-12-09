// Review 1 of 1ea2f603: the reviewer's experiments as literals.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeApp, tx } from "./fake.ts";
import { callbackRoute, zenmoneyServer } from "./server-fixture.ts";

type Decision = { key: string; kind: string; reason: string | null; candidates: { id: string }[] };
type View = { status: { problems: string[]; synced: boolean; connected: boolean }; decisions: Decision[];
  accounts: { id: string; currency: string | null; mapped: string | null }[] };
const base = { income: 0, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3 };
const serverTimestamp = (env: Awaited<ReturnType<typeof zenmoneyServer>>) =>
  JSON.parse(String(env.db.prepare("SELECT value FROM ledger_zenmoney_state WHERE key='state'").get()?.value)).serverTimestamp as number;

async function mapped(t: import("node:test").TestContext) {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  const importCsv = async (lines: string[]) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n");
    const plan = await env.call<{ counts: unknown; token: string }>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content });
    await env.call("accounts.applyImport", { id: env.accounts.bbva, format: "csv", content, confirmation: plan.token });
    return plan.counts;
  };
  return { env, importCsv, ids: () => env.operations(env.accounts.bbva).map(row => row.id) };
}

test("1: выписка после ZenMoney сопоставляется по всей выписке — VENDING не теряется, Mercadona одна", async t => {
  const { env, importCsv, ids } = await mapped(t);
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 3.5, payee: "Mercadona" });
  await env.call("zenmoney.sync");
  assert.deepEqual(await importCsv(["v,2026-11-04,-3.50,EUR,VENDING", "m,2026-11-03,-3.50,EUR,MERCADONA"]), { insert: 1, same: 1, conflict: 0 });
  assert.deepEqual(ids(), [`zm:${tx("1")}`, "v"]);
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions, []);
});

test("1, 2: несколько кандидатов или сумма без похожего описания — «Требует решения»; строки ждут решения, не вставляются", async t => {
  const { env, importCsv, ids } = await mapped(t);
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 9.99, payee: "Netflix" });
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-11-05", outcome: 4.2, payee: "Café" });
  await env.call("zenmoney.sync");
  // Spotify the same day and a day later: doubts for Netflix. Two cafés for one: a doubt.
  assert.deepEqual(await importCsv(["s1,2026-11-04,-9.99,EUR,SPOTIFY", "s2,2026-11-03,-9.99,EUR,SPOTIFY",
    "c1,2026-11-05,-4.20,EUR,Café uno", "c2,2026-11-05,-4.20,EUR,Café dos", "o1,2026-11-06,-1.00,EUR,Otra"]),
  { insert: 1, same: 0, conflict: 0, pending: 4 });
  // Rows waiting for the owner are not in the ledger: the totals are not doubled.
  assert.deepEqual(ids(), [`zm:${tx("1")}`, `zm:${tx("2")}`, "o1"]);
  const view = await env.call<View>("zenmoney.view");
  assert.deepEqual(view.decisions.map(row => [row.key, row.kind, row.candidates.map(item => item.id)]),
    [[tx("1"), "duplicate", ["s1", "s2"]], [tx("2"), "duplicate", ["c1", "c2"]]]);
  // A repeat import while waiting adds nothing.
  assert.deepEqual(await importCsv(["s1,2026-11-04,-9.99,EUR,SPOTIFY", "c2,2026-11-05,-4.20,EUR,Café dos"]),
    { insert: 0, same: 0, conflict: 0, pending: 2 });
  // «Это она»: the ZenMoney operation is that row; the other candidate is a separate operation and goes in.
  await env.call("zenmoney.resolve", { key: tx("2"), action: "link", candidate: "c2" });
  assert.deepEqual(ids(), [`zm:${tx("1")}`, "c1", `zm:${tx("2")}`, "o1"]);
  // «Оставить обе»: the waiting rows go in.
  await env.call("zenmoney.resolve", { key: tx("1"), action: "separate" });
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions, []);
  assert.deepEqual(ids(), ["s2", `zm:${tx("1")}`, "s1", "c1", `zm:${tx("2")}`, "o1"]);
  // A repeat import afterwards: all known.
  assert.deepEqual(await importCsv(["s1,2026-11-04,-9.99,EUR,SPOTIFY", "c2,2026-11-05,-4.20,EUR,Café dos", "c1,2026-11-05,-4.20,EUR,Café uno"]),
    { insert: 0, same: 3, conflict: 0 });
});

test("2: ZenMoney после выписки — Netflix и Spotify одного дня не связываются сами", async t => {
  const { env, importCsv, ids } = await mapped(t);
  await importCsv(["s1,2026-11-03,-9.99,EUR,SPOTIFY P3A1", "m1,2026-11-02,-3.50,EUR,MERCADONA SINTESIS"]);
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 9.99, payee: "Netflix" });
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-11-03", outcome: 3.5, payee: "Mercadona" });
  assert.deepEqual(await env.call("zenmoney.sync"), { created: 0, linked: 1, updated: 0, deleted: 0, decisions: 1, problems: 0, hold: 0, transfers: 0 });
  assert.deepEqual(ids(), ["m1", "s1"]);
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions.map(row => [row.key, row.candidates.map(item => item.id)]),
    [[tx("1"), ["s1"]]]);
});

test("3, 7, 9: негодные записи пропускаются с причиной, serverTimestamp двигается, проблемы операций видны", async t => {
  const { env, ids } = await mapped(t);
  env.zm.instrument({ id: 9001, shortTitle: "USDT" });
  env.zm.account({ id: "zm-usdt", title: "Крипто", type: "checking", instrument: 9001, balance: 5 });
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: -5, payee: "Отрицательная" });
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-02-30", outcome: 5, payee: "Нет такой даты" });
  env.zm.transaction({ ...base, id: tx("3"), date: "2026-11-04", outcome: 1e13, payee: "Огромная" });
  env.zm.transaction({ ...base, id: tx("4"), date: "2026-11-05", outcome: 7, payee: "Годная" });
  env.zm.transaction({ ...base, id: tx("5"), date: "2026-11-06", outcome: 7, incomeInstrument: 777, outcomeInstrument: 777, payee: "Неизвестная" });
  env.zm.transaction({ ...base, id: tx("6"), date: "2026-11-07", outcome: 7, income: 2, incomeInstrument: 1, payee: "Две валюты" });
  const before = serverTimestamp(env);
  assert.deepEqual(await env.call("zenmoney.sync"), { created: 1, linked: 0, updated: 0, deleted: 0, decisions: 0, problems: 2, hold: 0, transfers: 0 });
  assert.ok(serverTimestamp(env) > before);
  assert.deepEqual(ids(), [`zm:${tx("4")}`]);
  const view = await env.call<View>("zenmoney.view");
  assert.deepEqual(view.status.problems, [
    "операция 2026-11-03 · -5 · BBVA Visa · Отрицательная: сумма -5",
    "операция 2026-02-30 · −5 · BBVA Visa · Нет такой даты: дата 2026-02-30",
    "операция 2026-11-04 · −10000000000000 · BBVA Visa · Огромная: сумма 10000000000000",
  ]);
  assert.equal(view.accounts.find(row => row.id === "zm-usdt")?.currency, "USDT");
  assert.deepEqual(view.decisions.map(row => [row.key, row.kind, row.reason]), [
    [tx("5"), "problem", `операция ${tx("5")}: неизвестная валюта ZenMoney 777`],
    [tx("6"), "problem", `операция ${tx("6")}: доход и расход в разных валютах на одном счёте`],
  ]);
  await env.call("zenmoney.resolve", { key: tx("5"), action: "dismiss" });
  assert.deepEqual((await env.call<{ problems: number }>("zenmoney.sync")).problems, 0);
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions.map(row => row.key), [tx("6")]);
  // Fixed in ZenMoney: it arrives, its problem goes.
  env.zm.change("transaction", tx("1"), { outcome: 5 });
  env.zm.change("transaction", tx("6"), { income: 0 });
  await env.call("zenmoney.sync");
  assert.deepEqual(ids(), [`zm:${tx("1")}`, `zm:${tx("4")}`, `zm:${tx("6")}`]);
  // The fixed record's problem goes; the two still broken stay until ZenMoney sends them valid.
  assert.deepEqual((await env.call<View>("zenmoney.view")).status.problems, [
    "операция 2026-02-30 · −5 · BBVA Visa · Нет такой даты: дата 2026-02-30",
    "операция 2026-11-04 · −10000000000000 · BBVA Visa · Огромная: сумма 10000000000000",
  ]);
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions, []);
});

test("3: операция в валюте, которой нет у сопоставленного счёта, — «Требует решения»", async t => {
  const { env, ids } = await mapped(t);
  env.zm.change("account", "zm-bbva", { instrument: 1 });
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 12, incomeInstrument: 1, outcomeInstrument: 1, payee: "Shop" });
  await env.call("zenmoney.sync");
  assert.deepEqual(ids(), []);
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions.map(row => [row.key, row.kind, row.reason]),
    [[tx("1"), "problem", `операция ${tx("1")}: валюты USD нет у счёта BBVA •• 1332`]]);
});

test("6: закрытый счёт не сопоставляется, после закрытия — проблема; смена и снятие сопоставления оставляют прежние операции", async t => {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("accounts.close", { id: env.accounts.tbank, closedOn: "2026-11-10" });
  await assert.rejects(env.call("zenmoney.map", { zmAccount: "zm-tb", account: env.accounts.tbank }), /Счёт закрыт/u);
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 5, incomeAccount: "zm-rev-eur", outcomeAccount: "zm-rev-eur", payee: "Uno" });
  await env.call("zenmoney.sync");
  await env.call("accounts.close", { id: env.accounts.revolut, closedOn: "2026-11-10" });
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-11-20", outcome: 6, incomeAccount: "zm-rev-eur", outcomeAccount: "zm-rev-eur", payee: "Dos" });
  await env.call("zenmoney.sync");
  assert.deepEqual(env.operations(env.accounts.revolut).map(row => row.id), [`zm:${tx("1")}`]);
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions.map(row => [row.key, row.kind, row.reason]),
    [[tx("2"), "problem", `операция ${tx("2")}: счёт Revolut •• 8901 закрыт 10.11.2026`]]);
  // Moving the mapping: the earlier operation stays, new ones go to the new account; unmapping stops new ones only.
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.bbva });
  assert.deepEqual(env.operations(env.accounts.revolut).map(row => row.id), [`zm:${tx("1")}`]);
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), [`zm:${tx("2")}`]);
  env.zm.change("transaction", tx("1"), { comment: "правка" });
  await env.call("zenmoney.sync");
  assert.deepEqual(env.operations(env.accounts.revolut).map(row => row.description), ["Uno · правка"]);
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: null });
  env.zm.transaction({ ...base, id: tx("3"), date: "2026-11-21", outcome: 7, incomeAccount: "zm-rev-eur", outcomeAccount: "zm-rev-eur", payee: "Tres" });
  await env.call("zenmoney.sync");
  assert.deepEqual([env.operations(env.accounts.revolut).length, env.operations(env.accounts.bbva).map(row => row.id)], [1, [`zm:${tx("2")}`]]);
});

test("5: «Отключить» и новое «Подключить» гасят выданные state", async t => {
  const env = await zenmoneyServer(t);
  await env.call("zenmoney.saveApp", { consumerKey: fakeApp.key, consumerSecret: fakeApp.secret });
  const { url: first } = await env.call<{ url: string }>("zenmoney.connect");
  const { url: second } = await env.call<{ url: string }>("zenmoney.connect");
  assert.equal((await env.harness.behavior.fetchHttp("GET", `${callbackRoute}${env.zm.authorize(first).search}`)).status, 400);
  await env.call("zenmoney.disconnect");
  assert.equal((await env.harness.behavior.fetchHttp("GET", `${callbackRoute}${env.zm.authorize(second).search}`)).status, 400);
  assert.equal((await env.call<View>("zenmoney.view")).status.connected, false);
});

test("4: первая синхронизация 5000 × 5000 и 5000 × 5000 одной суммы — быстро и пачками, другие вызовы не ждут её конца", { timeout: 60_000 }, async t => {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  const rows: string[] = [];
  const day = (n: number) => new Date(Date.UTC(2020, 0, 1) + (n % 1500) * 86_400_000).toISOString().slice(0, 10);
  const insert = env.db.prepare("INSERT INTO ledger_bank_operations VALUES (?, ?, ?, ?, ?, ?)");
  env.db.exec("BEGIN");
  for (let n = 0; n < 5000; n++) insert.run(env.accounts.bbva, `s${n}`, day(n), `-${100 + n}`, "EUR", `LUMEN ${n} SINTESIS`);
  // Small slice 14, item 2: the worst case slice 13's check named — 5 000 operations and 5 000 rows of ONE sum (99.99, no
  // other row has it), nameless, three or four a day on the same days. Each day has as many of both: 5 000 links.
  for (let n = 0; n < 5000; n++) insert.run(env.accounts.bbva, `q${n}`, day(n), "-9999", "EUR", "BIZUM TRANSFER");
  env.db.exec("COMMIT");
  for (let n = 0; n < 5000; n++) {
    env.zm.transaction({ ...base, id: tx(String(n + 1)), date: day(n), outcome: (100 + (n % 2 ? n : n + 5000)) / 100, payee: `Lumen ${n}` });
  }
  for (let n = 0; n < 5000; n++) env.zm.transaction({ ...base, id: tx(String(n + 10_001)), date: day(n), outcome: 99.99, payee: "" });
  rows.push("");
  await env.call("zenmoney.sync");
  let ticks = 0;
  const timer = setInterval(() => { ticks++; }, 5);
  const { pairingWork } = await import("../../src/core/zenmoney/match.ts");
  pairingWork.compared = 0;
  const started = performance.now();
  const cpu = process.cpuUsage();
  const counts = await env.call<{ created: number; linked: number; decisions: number }>("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  const used = process.cpuUsage(cpu);
  const elapsed = performance.now() - started;
  clearInterval(timer);
  // Small slice 13, item 3: the statement covers 2020-01-01…day 1499; an unpaired ZenMoney operation earlier than seven days
  // before its last day is «в выписке нет». Created: the even days 1492, 1494, 1496, 1498 in each of three runs — 12.
  assert.deepEqual([counts.linked, counts.created, counts.decisions], [2500 + 5000, 12, 2488]);
  // The first guard does not depend on the machine's load: each operation looks at the rows of its own window (three or
  // four a day, nine days), not at all 5 000 rows of its sum — one sum compared row by row would be 25 000 000.
  assert.ok(pairingWork.compared < 1_000_000, `сравнений ${pairingWork.compared}`);
  // The second guard: the processor's time of the transfer (user and system), not the wall clock a busy machine stretches
  // (the coordinator's release run at load 24–31: 9.3 s of wall clock). The wall clock is only printed, to read a failure.
  // 6 s: the transfer takes 2.6–2.7 s of processor at load 28–38; comparing every row of the sum with the days parsed each
  // time (the quadratic variant) takes 7.4–7.5 s.
  const cpuMs = (used.user + used.system) / 1000;
  t.diagnostic(`сравнений ${pairingWork.compared}, процессор ${Math.round(cpuMs)} мс, стенное ${Math.round(elapsed)} мс`);
  assert.ok(cpuMs < 6000, `процессор ${Math.round(cpuMs)} мс (стенное время ${Math.round(elapsed)} мс)`);
  assert.ok(ticks >= 5, `цикл событий освобождался ${ticks} раз`);
});

test("ревью 2: серия поездок — по одной связи на поездку в обоих порядках, без решений", async t => {
  const { env, importCsv, ids } = await mapped(t);
  for (const [n, date] of [["1", "2026-11-01"], ["2", "2026-11-02"], ["3", "2026-11-03"]]) {
    env.zm.transaction({ ...base, id: tx(n), date, outcome: 2.4, payee: "TMB" });
  }
  await env.call("zenmoney.sync");
  assert.deepEqual(await importCsv(["m3,2026-11-04,-2.40,EUR,TMB Metro Barcelona", "m2,2026-11-03,-2.40,EUR,TMB Metro Barcelona",
    "m1,2026-11-02,-2.40,EUR,TMB Metro Barcelona"]), { insert: 0, same: 3, conflict: 0 });
  assert.deepEqual(ids(), [`zm:${tx("1")}`, `zm:${tx("2")}`, `zm:${tx("3")}`]);
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions, []);
  // ZenMoney after the statement: the same pairs.
  for (const [n, date] of [["4", "2026-11-10"], ["5", "2026-11-11"]]) env.zm.transaction({ ...base, id: tx(n), date, outcome: 2.4, payee: "TMB" });
  await importCsv(["m4,2026-11-10,-2.40,EUR,TMB Metro Barcelona", "m5,2026-11-11,-2.40,EUR,TMB Metro Barcelona"]);
  assert.deepEqual((await env.call<{ linked: number; created: number; decisions: number }>("zenmoney.sync")),
    { created: 0, linked: 2, updated: 0, deleted: 0, decisions: 0, problems: 0, hold: 0, transfers: 0 });
});

test("ревью 2: операция, отвергнутая базой, — проблема с причиной, остальное переносится, повтор не падает", async t => {
  const { env, ids } = await mapped(t);
  for (let n = 1; n <= 5; n++) env.zm.transaction({ ...base, id: tx(String(n)), date: `2026-11-0${n}`, outcome: n, payee: `Lumen ${n}` });
  env.db.exec(`CREATE TEMP TRIGGER zm_refuse BEFORE INSERT ON ledger_bank_operations WHEN NEW.id = 'zm:${tx("3")}'
    BEGIN SELECT RAISE(ABORT, 'synthetic'); END`);
  assert.deepEqual(await env.call("zenmoney.sync"), { created: 4, linked: 0, updated: 0, deleted: 0, decisions: 0, problems: 1, hold: 0, transfers: 0 });
  assert.deepEqual(ids(), [1, 2, 4, 5].map(n => `zm:${tx(String(n))}`));
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions.map(row => [row.key, row.reason]),
    [[tx("3"), `операция ${tx("3")}: база Ledger не приняла запись`]]);
  assert.deepEqual(await env.call("zenmoney.sync"), { created: 0, linked: 0, updated: 0, deleted: 0, decisions: 0, problems: 0, hold: 0, transfers: 0 });
  env.db.exec("DROP TRIGGER zm_refuse");
  env.zm.change("transaction", tx("3"), { comment: "ещё раз" });
  await env.call("zenmoney.sync");
  assert.equal(ids().length, 5);
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions, []);
});

test("ревью 2: смена сопоставления с переносом уже перенесённых — предпросмотр, сверенные остаются", async t => {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  const rev = { ...base, incomeAccount: "zm-rev-eur", outcomeAccount: "zm-rev-eur" };
  env.zm.transaction({ ...rev, id: tx("1"), date: "2026-11-01", outcome: 5, payee: "Uno" });
  env.zm.transaction({ ...rev, id: tx("2"), date: "2026-11-02", outcome: 6, payee: "Dos" });
  env.zm.transaction({ ...base, id: tx("3"), date: "2026-11-02", income: 6, outcome: 6, incomeAccount: "zm-bbva", outcomeAccount: "zm-rev-eur" });
  await env.call("zenmoney.sync");
  await env.call("personal.label", { operations: [{ account: env.accounts.revolut, id: `zm:${tx("1")}` }], category: "cafe" });
  await env.call("accounts.confirmTransfer", { from: { account: env.accounts.revolut, id: `zm:${tx("3")}:out` },
    to: { account: env.accounts.bbva, id: `zm:${tx("3")}:in` } });
  // The ZenMoney account was mapped to the wrong owner account: it is BBVA, and the past operations should go there too.
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: null });
  const preview = await env.call<{ movable: number; kept: number; token: string }>("zenmoney.previewMove",
    { zmAccount: "zm-rev-eur", account: env.accounts.bbva });
  assert.deepEqual([preview.movable, preview.kept], [2, 1]);
  await assert.rejects(env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.bbva, move: "0".repeat(64) }), /устарел/u);
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.bbva, move: preview.token });
  assert.deepEqual(env.operations(env.accounts.revolut).map(row => row.id), [`zm:${tx("3")}:out`]);
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), [`zm:${tx("1")}`, `zm:${tx("2")}`, `zm:${tx("3")}:in`]);
  // The owner's label moved with its operation.
  const { rows } = await env.call<{ rows: { id: string; category: string | null }[] }>("personal.operations", { account: env.accounts.bbva });
  assert.equal(rows.find(row => row.id === `zm:${tx("1")}`)?.category, "cafe");
  // Later changes follow the new account.
  env.zm.change("transaction", tx("2"), { outcome: 7 });
  await env.call("zenmoney.sync");
  assert.equal(env.operations(env.accounts.bbva).find(row => row.id === `zm:${tx("2")}`)?.minor, "-700");
});
