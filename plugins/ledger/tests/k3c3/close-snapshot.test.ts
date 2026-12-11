// K3c-3 (spec §6.5): «Закрыть без подачи» fixes the quarter's composition as a filing does — the 303/349 rows, the IRPF
// deduction rows and the quarter's income — and «изменено после закрытия» is its difference with the live composition both
// ways, by the code of «После подачи». The calculations do not change: a quarter closed without filing is counted live
// (303 of III: 168,00 after the late purchase, as today). Reopening takes the snapshot off (the journal only adds); a filing
// supersedes it, naming what changed between; a quarter closed before gets its snapshot at the start (`migration`).
// Synthetic data; literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import plugin from "../../server.ts";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
const db = (s: { bb: { storage: { database(): unknown } } }) => s.bb.storage.database() as any;
const purchase = (id: string, date: string, minor = "24200", base = "20000", vat = "4200") => ({ projectId: "_general", id, supplier: "SYNTHTOOLS SL",
  category: "other", date, minor, currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: base, rate: "21", vatMinor: vat } });
async function buy(s: Stand, id: string, date: string) {
  await s.call("expenses.create", { clientId: null, expense: purchase(id, date) });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: id, regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: `ST-${id}` });
}

/** III: 1 000,00 + IVA paid 10.08 (r1), 100,00 + IVA issued 01.09 and unpaid (r3 waits, 25.09), a purchase 200,00 + 42,00 on 05.09. */
async function third(t: Parameters<typeof settlementStand>[0]) {
  const s = await settlementStand(t, [{ id: "r1", date: "2026-08-10", amount: "1210.00" }, { id: "r3", date: "2026-09-25", amount: "121.00" }], "2026-08-05T10:00:00Z");
  const first = await s.issue("2026-08-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await s.pay("r1", [{ invoiceId: first.id, minor: "121000" }]);
  await s.travel("2026-09-02");
  const late = await s.issue("2026-09-01", [{ description: "Консультации", minor: "10000", vat: "domestic" }], {}, false);
  await s.travel("2026-09-06");
  await buy(s, "early", "2026-09-05");
  await s.travel("2026-10-05");
  return { s, late };
}
const close = async (s: Stand) => {
  const preview = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await s.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: preview.token });
  return preview;
};
const quarterView = async (s: { call: Stand["call"] }) => (await s.call("periods.view")).years.find((row: any) => row.year === 2026).quarters.find((row: any) => row.quarter === 3);
const afterClose = async (s: { call: Stand["call"] }) => (await quarterView(s)).changed.filter((row: any) => row.kind === "after_close" && row.text.startsWith("После закрытия"))
  .map((row: any) => row.text);
const snapshots = (s: { bb: { storage: { database(): unknown } } }) => db(s).prepare("SELECT body FROM ledger_period_close_snapshots ORDER BY id").all()
  .map((row: any) => JSON.parse(String(row.body)));
const closeEntries = (s: { bb: { storage: { database(): unknown } } }) => db(s).prepare("SELECT body FROM ledger_period_journal WHERE key = 'close:2026:3' ORDER BY sequence").all()
  .map((row: any) => JSON.parse(String(row.body)));

const entriesLike = (s: { bb: { storage: { database(): unknown } } }) => db(s).prepare("SELECT key, body FROM ledger_period_journal WHERE key LIKE 'close:2026:3%' ORDER BY sequence")
  .all().map((row: any) => [row.key, JSON.parse(String(row.body)).action, JSON.parse(String(row.body)).reason]);

test("предпросмотр называет, что будет зафиксировано: состав 303, вычеты IRPF, доход квартала", async t => {
  const { s } = await third(t);
  const preview = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  assert.deepEqual(preview.fixed, [
    "Состав 303: продажи — 2, база 1 100,00 €, IVA 231,00 €; покупки — 1, база 200,00 €, IVA 42,00 €",
    "Вычеты IRPF: строк 1 — 200,00 €",
    "Доход квартала (IRPF): строк 1 — 1 000,00 €",
  ]);
});

test("закрытие пишет снимок и ссылается на него в журнале; изменено после закрытия — в обе стороны; 303 по-прежнему живой (168,00)", async t => {
  const { s, late } = await third(t);
  await close(s);
  const [snapshot] = snapshots(s);
  const [entry] = closeEntries(s);
  assert.deepEqual([snapshot.year, snapshot.quarter, snapshot.reason, snapshot.entry], [2026, 3, "close", entry.id]);
  assert.deepEqual(entry.fixed, [{ store: "ledger_period_close_snapshots", id: entry.id }]);
  assert.deepEqual(await afterClose(s), []);
  // After the close: a purchase dated in III, the early one cut to 100,00 + 21,00, the late invoice paid on 25.09.
  await buy(s, "late", "2026-09-10");
  await s.call("expenses.update", { projectId: "_general", expenseId: "early", clientId: null, expense: purchase("early", "2026-09-05", "12100", "10000", "2100") });
  await s.pay("r3", [{ invoiceId: late.id, minor: "12100" }]);
  assert.deepEqual(await afterClose(s), [
    "После закрытия III квартала 2026 — 303: Synthtools SL — база −100,00 €, IVA −21,00 €",
    "После закрытия III квартала 2026 — 303: Synthtools SL — база 200,00 €, IVA 42,00 €",
    "После закрытия III квартала 2026 — IRPF: Synthtools SL — −100,00 €",
    "После закрытия III квартала 2026 — IRPF: Synthtools SL — 200,00 €",
    "После закрытия III квартала 2026: доход +100,00 €",
  ]);
  // 231,00 − (21,00 + 42,00): the closed quarter is still counted live (K3c-4 changes it, not this slice).
  assert.equal((await s.call("spainTax.quarter", { year: 2026, quarter: 3 })).resultMinor, "16800");
});

test("переоткрытие снимает снимок: строк «изменено после закрытия» нет, снимок в таблице остаётся, журнал — reopened", async t => {
  const { s } = await third(t);
  await close(s);
  await buy(s, "late", "2026-09-10");
  const reopen = await s.call("periods.previewReopenQuarter", { year: 2026, quarter: 3 });
  await s.call("periods.reopenQuarter", { year: 2026, quarter: 3, reason: "Пришёл счёт", confirmation: reopen.token });
  assert.deepEqual(await afterClose(s), []);
  assert.equal(snapshots(s).length, 1);
  assert.deepEqual(closeEntries(s).map((row: any) => row.action), ["closed", "reopened"]);
});

test("подача 303 после закрытия: часть IVA снимка заменена; составы совпали — без причины; разошлись — одна строка «При подаче изменилось»", async t => {
  const same = await third(t);
  await close(same.s);
  await recordFiling(same.s.call, "303", 2026, 3, "2026-10-05");
  // K3c-3.1: 303 replaces the IVA part only; the close stays for the IRPF part (130 not filed).
  assert.deepEqual(entriesLike(same.s), [["close:2026:3", "closed", null], ["close:2026:3:303", "superseded", null]]);
});

test("подача 303 после закрытия с поздней покупкой: «При подаче изменилось: 303 — строк 1, база 200,00 €, IVA 42,00 €.»", async t => {
  const { s } = await third(t);
  await close(s);
  await buy(s, "late", "2026-09-10");
  await recordFiling(s.call, "303", 2026, 3, "2026-10-05");
  assert.deepEqual(entriesLike(s), [["close:2026:3", "closed", null], ["close:2026:3:303", "superseded", "При подаче изменилось: 303 — строк 1, база 200,00 €, IVA 42,00 €."]]);
});

test("квартал, закрытый без снимка: страж называет; запуск пишет снимок переносом (migration, «сверьте»), второй запуск — ничего", async t => {
  const { s } = await third(t);
  await close(s);
  db(s).prepare("DELETE FROM ledger_period_close_snapshots").run();
  assert.deepEqual((await s.call("periods.check")).findings, [{ period: "III квартал 2026",
    text: "Квартал закрыт без подачи, а состав закрытия не зафиксирован: «изменено после закрытия» не с чем сравнить. Перезапустите плагин; если повторится — сообщите." }]);
  const restart = async (host: any) => {
    const started = await host.harness.lifecycle.reload((next: any) => plugin(next));
    t.after(() => started.harness.lifecycle.dispose());
    const token = (await (await started.harness.behavior.fetchHttp("POST", "/owner/unlock", {
      headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}" })).json()).token;
    return { ...started, call: (method: string, input: object = {}) => started.harness.behavior.callRpc(method, { token, ...input }) as Promise<any> };
  };
  const once = await restart(s);
  assert.deepEqual((await once.call("periods.check")).ok, true);
  assert.deepEqual(snapshots(once).map((row: any) => [row.reason, row.entry === closeEntries(once)[0].id]), [["migration", true]]);
  assert.ok((await quarterView(once)).changed.some((row: any) => row.kind === "after_close"
    && row.text === "Состав III квартала 2026 зафиксирован при обновлении Ledger 05.10.2026 по данным на ту дату, а не на дату закрытия — сверьте."));
  const twice = await restart(once);
  assert.equal(snapshots(twice).length, 1);
});

test("копия: снимок закрытия — своя группа (после неё — сделки обмена среза 18 и территория клиента аудита C); восстановление в пустой профиль переносит его как есть", async t => {
  const { capture, decode, restore, snapshotGroups } = await import("../../src/adapters/bb/backup/snapshot.ts");
  const { setup } = await import("../server/fixture.ts");
  // The owner's answers about accounts of ZenMoney outside Ledger (small slice 20) came after them, as a group of their own.
  assert.deepEqual(snapshotGroups.slice(-4), [["ledger_period_close_snapshots"], ["ledger_exchange_deals", "ledger_exchange_deal_operations"],
    ["ledger_client_territory"], ["ledger_zenmoney_outside", "ledger_zenmoney_outside_operations"]]);
  const { s } = await third(t);
  await close(s);
  const copy = decode(capture(db(s), "2026-10-05T11:00:00.000Z", 50_000_000));
  const empty = await setup(t);
  await restore(db(empty), copy);
  assert.deepEqual(snapshots(empty).map((row: any) => [row.year, row.quarter, row.reason]), [[2026, 3, "close"]]);
});
