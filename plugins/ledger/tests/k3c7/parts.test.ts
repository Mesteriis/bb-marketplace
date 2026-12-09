// K3c-7, the findings of K3c-3.1's review: which part of a closing's snapshot is compared follows what is filed (303, 349,
// 130), not the journal's entries about parts — a close superseded whole by a build before (115845b1) or after a rollback
// keeps comparing the part not filed; a filed 349 replaces only its part. Synthetic data; literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
const db = (s: Stand) => s.bb.storage.database() as any;
async function buy(s: Stand, id: string, date: string) {
  await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id, supplier: "SYNTHTOOLS SL", category: "other", date, minor: "24200",
    currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: id, regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: `ST-${id}` });
}
async function closedThird(t: Parameters<typeof settlementStand>[0], eu = false) {
  const s = await settlementStand(t, [], "2026-08-05T10:00:00Z");
  if (eu) await s.call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Cliente UE", country: "DE", taxId: "DE999999999",
    taxKind: "eu_business", address: "Straße 1, Berlin" });
  await s.issue("2026-08-05", [{ description: "Консультации", minor: "100000", vat: eu ? "eu_b2b" : "domestic" }]);
  await s.travel("2026-10-05");
  const preview = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await s.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: preview.token });
  return s;
}
/** What 115845b1 wrote at a filing of one model (and at its start after a rollback): the close superseded whole. */
function supersedeWhole(s: Stand) {
  const close = JSON.parse(String(db(s).prepare("SELECT body FROM ledger_period_journal WHERE key='close:2026:3' AND json_extract(body, '$.action')='closed'").get().body));
  const entry = { ...close, id: "old-build-supersede", action: "superseded", actor: "ledger", at: "2026-10-05T10:00:00.000Z", reason: null };
  delete entry.fixed;
  db(s).prepare("INSERT INTO ledger_period_journal (id, key, body) VALUES (?, ?, ?)").run(entry.id, entry.key, JSON.stringify(entry));
}
const afterClose = async (s: Stand) => (await s.call("periods.view")).years.find((row: any) => row.year === 2026).quarters.find((row: any) => row.quarter === 3)
  .changed.filter((row: any) => row.kind === "after_close").map((row: any) => row.text);
const parts = (s: Stand) => db(s).prepare("SELECT key, body FROM ledger_period_journal WHERE key LIKE 'close:2026:3:%' ORDER BY sequence").all()
  .map((row: any) => [row.key, JSON.parse(row.body).reason]);

test("(а) закрыт и подана 303 на прежней сборке (закрытие снято целиком): поздний расход IRPF виден — 130 не подана", async t => {
  const s = await closedThird(t);
  supersedeWhole(s);
  await recordFiling(s.call, "303", 2026, 3, "2026-10-05");
  await buy(s, "late", "2026-09-10");
  assert.deepEqual(await afterClose(s), ["После закрытия III квартала 2026 — IRPF: Synthtools SL — 200,00 €"]);
});

test("(б) часть 303 записана, затем откат дописал «снято целиком»: после возврата строка IRPF видна", async t => {
  const s = await closedThird(t);
  await recordFiling(s.call, "303", 2026, 3, "2026-10-05");
  supersedeWhole(s);
  await buy(s, "late", "2026-09-10");
  assert.deepEqual(await afterClose(s), ["После закрытия III квартала 2026 — IRPF: Synthtools SL — 200,00 €"]);
  assert.deepEqual(parts(s), [["close:2026:3:303", null]]);
});

test("подана только 349: заменена только её часть — поздняя покупка видна по 303 и IRPF; причина замены названа", async t => {
  const s = await closedThird(t, true);
  await recordFiling(s.call, "349", 2026, 3, "2026-10-05");
  await buy(s, "late", "2026-09-10");
  assert.deepEqual(await afterClose(s), ["После закрытия III квартала 2026 — 303: Synthtools SL — база 200,00 €, IVA 42,00 €",
    "После закрытия III квартала 2026 — IRPF: Synthtools SL — 200,00 €"]);
  assert.deepEqual(parts(s), [["close:2026:3:349", "При подаче 349 база внутрисоюзных операций та же: 1 000,00 €."]]);
});

test("п. 5 проверки: прежняя «:vat», записанная после подачи только 349, — за 349; поздняя покупка, затем подача 303 — запись «:303» с причиной", async t => {
  const s = await closedThird(t, true);
  await recordFiling(s.call, "349", 2026, 3, "2026-10-05");
  // As 97eb0045 wrote it: the IVA part as `:vat` after a filing of 349 alone.
  const part = db(s).prepare("SELECT id, body FROM ledger_period_journal WHERE key = 'close:2026:3:349'").get();
  db(s).prepare("UPDATE ledger_period_journal SET key = 'close:2026:3:vat', body = ? WHERE id = ?").run(JSON.stringify({ ...JSON.parse(String(part.body)), key: "close:2026:3:vat" }), part.id);
  await s.travel("2026-10-06");
  await buy(s, "late", "2026-09-10");
  await recordFiling(s.call, "303", 2026, 3, "2026-10-06");
  assert.deepEqual(parts(s), [["close:2026:3:vat", "При подаче 349 база внутрисоюзных операций та же: 1 000,00 €."],
    ["close:2026:3:303", "При подаче изменилось: 303 — строк 1, база 200,00 €, IVA 42,00 €."]]);
});
