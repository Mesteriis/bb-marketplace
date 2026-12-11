// K3d-6b, decision 1 (the coordinator, 10.12.2026): a declaration that closes a period is loaded after its preview — what it
// fixes (as «Закрыть без подачи» shows the composition), the close without filing it takes off with what changed, the guard's
// findings (they never refuse). The load takes the preview's token; the token stands for what was shown, not for the whole
// base: a write that changes nothing shown keeps it, one that changes it is refused naming what changed. Ledger loads
// declarations one by one (the archive screen has no batch load): one preview per declaration. Synthetic data; literals by hand
// (one sale of 1 000 € + 21 % IVA = 210 €, a purchase of 100 € + 21 € IVA).
import assert from "node:assert/strict";
import { test } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
const declaration = { kind: "declaration", id: "d1", periodId: "p3T", model: "303", formVersion: "2026", documentId: "f1", filingYear: 2026,
  filingDueOn: null, directDebitDueOn: null, deadlineSource: null };
const sale = "Состав 303: продажи — 1, база 1 000,00 €, IVA 210,00 €; покупки — 0, база 0,00 €, IVA 0,00 €";
// The books' line writes sums with no-break spaces (as «Закрыть без подачи» shows them).
const pending = "Не проведено в книгах: 10.09.2026 · Счёт DEAL/2026/1 · Синтетический клиент · 1\u00a0210,00\u00a0€";

async function third(t: Parameters<typeof settlementStand>[0]) {
  const s = await settlementStand(t, [], "2026-09-10T10:00:00Z");
  await s.issue("2026-09-10", [{ description: "Работы", minor: "100000", vat: "domestic" }]);
  await s.travel("2026-10-05");
  await s.call("taxArchive.add", { kind: "period", id: "p3T", taxpayerId: "biz", year: 2026, code: "3T" });
  await s.call("taxArchive.add", { kind: "document", id: "f1", periodId: "p3T", name: "303.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  return s;
}
const purchase = (s: Stand, id: string, date: string) => s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id, supplier: "Synthtools SL",
  category: "other", date, minor: "12100", currency: "EUR", basis: "Factura", vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" } } })
  .then(() => s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: id, regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: id }));
const declarations = (s: Stand) => (s.bb.storage.database() as unknown as { prepare(sql: string): { all(): unknown[] } })
  .prepare("SELECT id FROM ledger_tax_archive WHERE kind='declaration'").all().length;

test("без предпросмотра декларация 303 не загружается; предпросмотр — состав, находка стража; загрузка с его токеном", async t => {
  const s = await third(t);
  const { rawRpc, unlock } = s as unknown as { rawRpc: (method: string, input: object) => Promise<unknown>; unlock(): Promise<string> };
  await assert.rejects(rawRpc("taxArchive.add", { token: await unlock(), ...declaration }), { code: "invalid",
    message: "Декларация Modelo 303 загружается с предпросмотром: сначала посмотрите, что она зафиксирует в квартале, затем загрузите." });
  const shown = await s.call("taxArchive.previewDeclaration", declaration);
  assert.deepEqual({ ...shown, token: typeof shown.token }, { title: "Загрузить декларацию Modelo 303 за 3T 2026", fixed: [sale], superseded: null,
    findings: [pending], token: "string" });
  assert.equal(declarations(s), 0, "предпросмотр ничего не пишет");
  assert.equal((await s.call("taxArchive.addDeclaration", { declaration, confirmation: shown.token })).id, "d1");
});

test("токен держит показанное: расход IV квартала его не старит; покупка III — отказ с тем, что изменилось", async t => {
  const s = await third(t);
  const shown = await s.call("taxArchive.previewDeclaration", declaration);
  await purchase(s, "iv-1", "2026-10-02");
  const again = await s.call("taxArchive.previewDeclaration", declaration);
  assert.equal(again.token, shown.token);
  await purchase(s, "iii-1", "2026-09-15");
  await assert.rejects(s.call("taxArchive.addDeclaration", { declaration, confirmation: shown.token }), { code: "conflict",
    message: `Показанное в предпросмотре изменилось: было — ${sale}, стало — Состав 303: продажи — 1, база 1 000,00 €, IVA 210,00 €; покупки — 1, база 100,00 €, IVA 21,00 €; `
      + "Не проведено в книгах: 15.09.2026 · Покупка iii-1 · Synthtools SL · 100,00\u00a0€. "
      + "Посмотрите предпросмотр снова — декларация не загружена." });
  assert.equal(declarations(s), 0);
  const fresh = await s.call("taxArchive.previewDeclaration", declaration);
  assert.equal((await s.call("taxArchive.addDeclaration", { declaration, confirmation: fresh.token })).id, "d1");
});

test("квартал закрыт без подачи: предпросмотр 303 и 130 называет снимаемую часть закрытия и что изменилось", async t => {
  const s = await third(t);
  const close = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await s.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: close.token });
  assert.equal((await s.call("taxArchive.previewDeclaration", declaration)).superseded,
    "III квартал 2026 закрыт без подачи 05.10.2026: подача 303 снимает эту часть закрытия. Состав тот же.");
  await purchase(s, "iii-1", "2026-09-15");
  assert.equal((await s.call("taxArchive.previewDeclaration", declaration)).superseded,
    "III квартал 2026 закрыт без подачи 05.10.2026: подача 303 снимает эту часть закрытия. При подаче изменилось: 303 — строк 1, база 100,00 €, IVA 21,00 €.");
  const irpf = await s.call("taxArchive.previewDeclaration", { ...declaration, id: "d130", model: "130" });
  // The purchase (base 100 €) is an IRPF deduction of the quarter too: the 130 fixes it, against the close's none.
  assert.deepEqual([irpf.fixed, irpf.superseded], [["Вычеты IRPF: строк 1 — 100,00 €", "Доход квартала (IRPF): строк 0 — 0,00 €"],
    "III квартал 2026 закрыт без подачи 05.10.2026: подача 130 снимает эту часть закрытия. При подаче изменилось: вычеты IRPF — строк 1, +100,00 €."]);
});

test("незакончившийся период — отказ уже в предпросмотре", async t => {
  const s = await settlementStand(t, [], "2026-09-10T10:00:00Z");
  await s.call("taxArchive.add", { kind: "period", id: "p3T", taxpayerId: "biz", year: 2026, code: "3T" });
  await s.call("taxArchive.add", { kind: "document", id: "f1", periodId: "p3T", name: "303.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await assert.rejects(s.call("taxArchive.previewDeclaration", declaration), { code: "invalid",
    message: "Период 3T 2026 ещё не закончился (последний день — 30.09.2026): декларацию Modelo 303 за него не загрузить до 01.10.2026." });
});

test("токен держит показанное, второй случай: квартал закрыли без подачи после предпросмотра — отказ называет снимаемое закрытие", async t => {
  const s = await third(t);
  const shown = await s.call("taxArchive.previewDeclaration", declaration);
  const close = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await s.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: close.token });
  await assert.rejects(s.call("taxArchive.addDeclaration", { declaration, confirmation: shown.token }), { code: "conflict",
    message: "Показанное в предпросмотре изменилось: стало — III квартал 2026 закрыт без подачи 05.10.2026: подача 303 снимает эту часть закрытия. Состав тот же. "
      + "Посмотрите предпросмотр снова — декларация не загружена." });
  assert.equal(declarations(s), 0);
});

test("старый `taxArchive.add` не принимает и 130 (не только 303): без предпросмотра — отказ, декларации нет", async t => {
  const s = await third(t);
  const { rawRpc, unlock } = s as unknown as { rawRpc: (method: string, input: object) => Promise<unknown>; unlock(): Promise<string> };
  await assert.rejects(rawRpc("taxArchive.add", { token: await unlock(), ...declaration, id: "d130", model: "130" }), { code: "invalid",
    message: "Декларация Modelo 130 загружается с предпросмотром: сначала посмотрите, что она зафиксирует в квартале, затем загрузите." });
  assert.equal(declarations(s), 0);
});
