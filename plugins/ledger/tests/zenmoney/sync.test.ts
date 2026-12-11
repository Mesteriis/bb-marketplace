import assert from "node:assert/strict";
import { test } from "node:test";
import { tx } from "./fake.ts";
import { zenmoneyServer } from "./server-fixture.ts";

type View = {
  status: { connected: boolean; needsReconnect: boolean; lastError: string | null; synced: boolean; hold: number; lastSyncAt: string | null };
  accounts: { id: string; currency: string | null; digits: string[]; mapped: string | null; suggestion: string | null; balanceMinor: string | null }[];
  decisions: { key: string; kind: string; candidates: { id: string }[]; current: { id: string } | null; planned: { minor: string } | null }[];
  tags: { id: string; category: string | null; source: string }[];
};
const counts = (value: Partial<Record<string, number>>) => ({ created: 0, linked: 0, updated: 0, deleted: 0, decisions: 0, problems: 0, hold: 0, ...value });

test("синхронизация: тело каждого запроса к /v8/diff/ — только метки времени; serverTimestamp из прошлого ответа", async t => {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  env.zm.transaction({ id: tx("1"), date: "2026-11-03", income: 0, outcome: 12.5, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva",
    incomeInstrument: 3, outcomeInstrument: 3, payee: "Mercadona" });
  await env.call("zenmoney.sync");
  await env.call("zenmoney.sync");
  const diffs = env.zm.requests.filter(row => row.path === "/v8/diff/");
  assert.equal(diffs.length, 3);
  for (const request of diffs) {
    assert.equal(request.method, "POST");
    assert.equal(request.headers["content-type"], "application/json");
    assert.match(request.headers.authorization ?? "", /^Bearer synthetic-access-\d+-c0ffee$/u);
    const body = JSON.parse(request.body) as Record<string, unknown>;
    assert.deepEqual(Object.keys(body), ["currentClientTimestamp", "serverTimestamp"]);
    assert.ok(Object.values(body).every(value => typeof value === "number"), "в теле только числа");
  }
  const stamps = diffs.map(row => (JSON.parse(row.body) as { serverTimestamp: number }).serverTimestamp);
  assert.deepEqual(stamps, [0, 1_796_000_011, 1_796_000_012]);
  // Only token and diff requests ever left Ledger.
  assert.deepEqual([...new Set(env.zm.requests.map(row => `${row.method} ${row.path}`))], ["POST /oauth2/token/", "POST /v8/diff/"]);
});

test("сопоставление: подсказки, без сопоставления операций нет, после — и прошлые; hold ждёт; перевод — две операции и предложение", async t => {
  const env = await zenmoneyServer(t);
  await env.connect();
  env.zm.transaction({ id: tx("1"), date: "2026-11-03", income: 0, outcome: 12.5, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva",
    incomeInstrument: 3, outcomeInstrument: 3, payee: "Mercadona", tag: ["tag-food"] });
  env.zm.transaction({ id: tx("2"), date: "2026-11-04", income: 0, outcome: 3.3, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva",
    incomeInstrument: 3, outcomeInstrument: 3, payee: "Café", hold: true });
  env.zm.transaction({ id: tx("3"), date: "2026-11-05", income: 100, outcome: 100, incomeAccount: "zm-rev-eur", outcomeAccount: "zm-bbva",
    incomeInstrument: 3, outcomeInstrument: 3 });
  env.zm.transaction({ id: tx("4"), date: "2026-11-06", income: 0, outcome: 950.25, incomeAccount: "zm-tb", outcomeAccount: "zm-tb",
    incomeInstrument: 2, outcomeInstrument: 2, payee: "Shop", opOutcome: 10, opOutcomeInstrument: 1 });
  // Fix 1 of the current-balance task: «Кошелёк» matches no Ledger account — the sync makes a Ledger wallet for it and binds it.
  assert.deepEqual(await env.call("zenmoney.sync"), { ...counts({ hold: 1, transfers: 0 }), accounts: ["Кошелёк"] });
  const wallet = (await env.call<{ accounts: { id: string; bank: string }[] }>("accounts.list")).accounts.find(row => row.bank === "Кошелёк")!.id;
  const view = await env.call<View>("zenmoney.view");
  assert.deepEqual(view.accounts.map(row => [row.id, row.currency, row.digits, row.balanceMinor, row.mapped, row.suggestion]), [
    ["zm-bbva", "EUR", ["1332"], "183425", null, env.accounts.bbva],
    ["zm-cash", "EUR", [], "4000", wallet, null],
    ["zm-rev-eur", "EUR", [], "8000", null, env.accounts.revolut],
    ["zm-rev-usd", "USD", [], "2150", null, env.accounts.revolut],
    ["zm-tb", "RUB", ["4321"], "-120050", null, env.accounts.tbank],
  ]);
  assert.deepEqual(env.operations(env.accounts.bbva), []);
  assert.equal(view.status.hold, 1);

  // Small slice 20: the transfer's other side is on «zm-rev-eur», not mapped yet — one question «чей это счёт».
  assert.deepEqual(await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva }), counts({ created: 2, decisions: 1, hold: 1 }));
  assert.deepEqual(env.operations(env.accounts.bbva), [
    { id: `zm:${tx("1")}`, date: "2026-11-03", minor: "-1250", currency: "EUR", description: "Mercadona" },
    { id: `zm:${tx("3")}:out`, date: "2026-11-05", minor: "-10000", currency: "EUR", description: "Перевод ZenMoney" },
  ]);
  assert.deepEqual(await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut }), counts({ created: 1, hold: 1 }));
  await env.call("zenmoney.map", { zmAccount: "zm-tb", account: env.accounts.tbank });
  assert.deepEqual(env.operations(env.accounts.tbank).map(row => [row.minor, row.currency, row.description]),
    [["-95025", "RUB", "Shop · 10.00 USD"]]);
  // The transfer is proposed, not confirmed.
  const transfers = await env.call<{ suggested: { from: { id: string }; to: { id: string }; minor: string }[]; decided: unknown[] }>("accounts.transfers");
  assert.deepEqual(transfers.suggested.map(row => [row.from.id, row.to.id, row.minor]), [[`zm:${tx("3")}:out`, `zm:${tx("3")}:in`, "10000"]]);
  assert.deepEqual(transfers.decided, []);

  // Rules on the mapping: one ZenMoney account per (owner account, currency); a wrong currency.
  await assert.rejects(env.call("zenmoney.map", { zmAccount: "zm-rev-usd", account: env.accounts.bbva }), /нет валюты USD/u);
  await env.call("zenmoney.map", { zmAccount: "zm-rev-usd", account: env.accounts.revolut });
  await assert.rejects(env.call("zenmoney.map", { zmAccount: "zm-cash", account: env.accounts.revolut }), /уже сопоставлен/u);

  // Confirmed in ZenMoney: the held operation arrives.
  env.zm.change("transaction", tx("2"), { hold: false });
  // Small slice 16: the transfer proposed above (both sides of ZenMoney's one transfer) is confirmed by this sync.
  assert.deepEqual(await env.call("zenmoney.sync"), counts({ created: 1, transfers: 1 }));
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), [`zm:${tx("1")}`, `zm:${tx("2")}`, `zm:${tx("3")}:out`]);
  // A repeat changes nothing.
  assert.deepEqual(await env.call("zenmoney.sync"), counts({ transfers: 0 }));
});

test("дубли: ZenMoney после выписки связывает, несколько кандидатов — «Требует решения»; выписка после ZenMoney — same", async t => {
  const env = await zenmoneyServer(t);
  await env.connect();
  const csv = ["id,date,amount,currency,description", "s1,2026-11-02,-12.50,EUR,MERCADONA SINTESIS",
    "s2,2026-11-10,-4.20,EUR,Café uno", "s3,2026-11-10,-4.20,EUR,Café dos"].join("\n");
  const plan = await env.call<{ token: string }>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content: csv });
  await env.call("accounts.applyImport", { id: env.accounts.bbva, format: "csv", content: csv, confirmation: plan.token });
  const base = { income: 0, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3 };
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 12.5, payee: "Mercadona" });
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-11-10", outcome: 4.2, payee: "Café" });
  env.zm.transaction({ ...base, id: tx("3"), date: "2026-11-20", outcome: 7, payee: "Kiosko" });
  await env.call("zenmoney.sync");
  assert.deepEqual(await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva }),
    counts({ created: 1, linked: 1, decisions: 1 }));
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), ["s1", "s2", "s3", `zm:${tx("3")}`]);
  const view = await env.call<View>("zenmoney.view");
  assert.deepEqual(view.decisions.map(row => [row.key, row.kind, row.candidates.map(item => item.id)]), [[tx("2"), "duplicate", ["s2", "s3"]]]);
  await env.call("zenmoney.resolve", { key: tx("2"), action: "link", candidate: "s3" });
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions, []);
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), ["s1", "s2", "s3", `zm:${tx("3")}`]);

  // A statement after ZenMoney: the kiosk payment is `same`, the new one is inserted; a repeat stays `same`.
  const later = ["id,date,amount,currency,description", "s4,2026-11-21,-7.00,EUR,KIOSKO", "s5,2026-11-22,-1.00,EUR,Chicle"].join("\n");
  const preview = await env.call<{ counts: unknown; token: string }>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content: later });
  assert.deepEqual(preview.counts, { insert: 1, same: 1, conflict: 0 });
  await env.call("accounts.applyImport", { id: env.accounts.bbva, format: "csv", content: later, confirmation: preview.token });
  assert.deepEqual(env.operations(env.accounts.bbva).map(row => row.id), ["s1", "s2", "s3", `zm:${tx("3")}`, "s5"]);
  const again = await env.call<{ counts: unknown }>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content: later });
  assert.deepEqual(again.counts, { insert: 0, same: 2, conflict: 0 });
});
