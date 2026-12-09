// K3 tails over the plugin's RPC: «Периоды» read the freezes of documents and dates from their own stores — an issued
// invoice (F3), the posted books (F12), a filing's result (F9), a write-off (F11), a cash count — and show each in
// `frozen` of its period; a year with documents and no freezes is on the ribbon. Synthetic data; literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";
import { rectify } from "../settlements/filing.ts";
import { documentFreezes } from "../../src/adapters/bb/periods/documents.ts";

const level = (view: any, year: number, quarter?: number, month?: string) => {
  const own = view.years.find((row: any) => row.year === year);
  if (quarter === undefined) return own;
  const q = own.quarters.find((row: any) => row.quarter === quarter);
  return month ? q.months.find((row: any) => row.month === month) : q;
};

test("frozen: счёт III (F3), проведённые книги (F12), результат подачи 303 (F9), списание (F11), сверка наличных — каждое у своего периода", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await stand.issue("2026-08-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await stand.call("books.post");
  await stand.call("irpf.saveAsset", { id: null, title: "Монитор (синтетика)", group: "information", inServiceOn: "2026-08-05", isNew: true, source: null, costMinor: "45000" });
  for (const record of [
    { kind: "period", id: "p3", taxpayerId: "biz", year: 2026, code: "3T" },
    { kind: "document", id: "f3", periodId: "p3", name: "303-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-10-20" },
    { kind: "declaration", id: "d303", periodId: "p3", model: "303", formVersion: "2026", documentId: "f3", filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null },
    // A 130 of III in the archive: its dates closed, an asset of August has its write-off fixed (F11).
    { kind: "declaration", id: "d130", periodId: "p3", model: "130", formVersion: "2026", documentId: "f3", filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null },
  ]) await stand.call("taxArchive.add", record);
  await stand.call("spainTax.recordFiled", { declarationId: "d303", resultMinor: "21000", pendingMinor: "0", outcome: "pay" });
  // A cash count by the owner's action: a wallet EUR counted on 15.11 (nothing in it).
  const wallet = await stand.call("accounts.create", { bank: "Наличные EUR", country: "ES", purpose: "personal", kind: "cash", currencies: ["EUR"] });
  const counted = { wallet: wallet.id, on: "2026-11-15", minor: "0" };
  const preview = await stand.call("accounts.previewCashCount", counted);
  await stand.call("accounts.applyCashCount", { ...counted, confirmation: preview.token, lines: [] });
  const view = await stand.call("periods.view");
  assert.deepEqual(level(view, 2026, 3).frozen.filter((row: any) => ["invoices", "books", "filing_result"].includes(row.kind)), [
    { kind: "invoices", label: "Счета выставлены: 1 — номер, строки и стороны не правятся; исправление — новым документом", on: "2026-08-05" },
    { kind: "filing_result", label: "Модель 303: результат подачи внесён — 210,00 €", on: "2026-12-05" },
    { kind: "books", label: "Книги: проведено записей 1", on: "2026-12-05" },
  ]);
  assert.deepEqual(level(view, 2026).frozen.filter((row: any) => row.kind === "write_off"),
    [{ kind: "write_off", label: "Списание средства «Монитор (синтетика)» зафиксировано: по таблице", on: "2026-12-05" }]);
  assert.deepEqual(level(view, 2026, 4, "2026-11").frozen,
    [{ kind: "cash_count", label: "Сверка наличных EUR на 15.11.2026: операции до этой даты — только с пересчётом сверки", on: "2026-11-15" }]);
  // The states by the freezes of periods only: III filed by its 130, the year and November open.
  assert.deepEqual([level(view, 2026).state, level(view, 2026, 3).state, level(view, 2026, 4, "2026-11").state], ["open", "filed", "open"]);
});

test("первый год ленты по документам: счёт 2025 без заморозок — 2025 на ленте", async t => {
  const stand = await settlementStand(t, [], "2026-02-05T10:00:00Z");
  await stand.issue("2025-11-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  assert.deepEqual((await stand.call("periods.view")).years.map((row: any) => row.year), [2026, 2025]);
});

test("непроведённое исправление счёта III от 10.12 (130 III подана) — в III квартале, не в декабре", async t => {
  const stand = await settlementStand(t, [], "2026-08-05T10:00:00Z");
  const third = await stand.issue("2026-08-05", [{ description: "Работы", minor: "100000", vat: "domestic" }]);
  await stand.travel("2026-10-15");
  for (const record of [{ kind: "period", id: "p3", taxpayerId: "biz", year: 2026, code: "3T" },
    { kind: "document", id: "f3", periodId: "p3", name: "130-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-10-15" },
    { kind: "declaration", id: "d3", periodId: "p3", model: "130", formVersion: "2026", documentId: "f3", filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null }])
    await stand.call("taxArchive.add", record);
  await stand.travel("2026-12-10");
  await rectify(stand, third.id, "2026-12-10", "-10000");
  const view = await stand.call("periods.view");
  const texts = (rows: any[]) => rows.filter((row: any) => row.kind === "books_pending").map((row: any) => row.text);
  // −100,00 and 21 % of IVA: −121,00 €.
  assert.deepEqual(texts(level(view, 2026, 3).changed), ["Не проведено в книгах: 10.12.2026 · Счёт DEAL/2026/R/1 · Синтетический клиент · −121,00 €"]);
  assert.deepEqual(texts(level(view, 2026, 3, "2026-08").changed), ["Не проведено в книгах: 05.08.2026 · Счёт DEAL/2026/1 · Синтетический клиент · 1 210,00 €"]);
  assert.deepEqual(texts(level(view, 2026, 4, "2026-12").changed), []);
});

test("день результата подачи (F9) и проведения книг (F12) — по поясу Ledger: запись 20.10 в 22:23 UTC по Мадриду уже 21.10", async t => {
  // The stand opens at 22:20 UTC of 20.10; the owner's session (five minutes) lives through the record at 22:23.
  const stand = await settlementStand(t, [], "2026-10-20T22:20:00Z");
  await stand.issue("2026-08-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  for (const record of [
    { kind: "period", id: "p3", taxpayerId: "biz", year: 2026, code: "3T" },
    { kind: "document", id: "f3", periodId: "p3", name: "303-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-10-20" },
    { kind: "declaration", id: "d303", periodId: "p3", model: "303", formVersion: "2026", documentId: "f3", filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null },
  ]) await stand.call("taxArchive.add", record);
  t.mock.timers.setTime(Date.parse("2026-10-20T22:23:00Z"));
  await stand.call("spainTax.recordFiled", { declarationId: "d303", resultMinor: "21000", pendingMinor: "0", outcome: "pay" });
  await stand.call("books.post");
  const days = (rows: readonly { kind: string; on: string | null }[]) => rows.filter(row => row.kind === "filing_result" || row.kind === "books").map(row => [row.kind, row.on]);
  // Europe/Madrid in October is UTC+2: 22:23 UTC is 00:23 of 21.10.
  assert.deepEqual(days(documentFreezes(stand.bb.storage.database() as any, "Europe/Madrid")), [["filing_result", "2026-10-21"], ["books", "2026-10-21"]]);
  // The screen by Ledger's own zone (the stand's: no zone on the card — Europe/Moscow, 01:23 of 21.10).
  assert.deepEqual(days(level(await stand.call("periods.view"), 2026, 3).frozen), [["filing_result", "2026-10-21"], ["books", "2026-10-21"]]);
});
