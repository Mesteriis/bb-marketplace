// K3 tails over the plugin's RPC: «Периоды» read the freezes of documents and dates from their own stores — an issued
// invoice (F3), the posted books (F12), a filing's result (F9), a write-off (F11), a cash count — and show each in
// `frozen` of its period; a year with documents and no freezes is on the ribbon. Synthetic data; literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";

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
  const db = stand.bb.storage.database() as any;
  db.prepare("INSERT INTO ledger_cash_counts (wallet, on_date, minor, body, author, at) VALUES ('cash-eur', '2026-11-15', '5000', ?, 'owner', '2026-11-15T18:00:00.000Z')")
    .run(JSON.stringify({ currency: "EUR" }));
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
