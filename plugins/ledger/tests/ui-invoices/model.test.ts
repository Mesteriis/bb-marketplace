import assert from "node:assert/strict";
import { test } from "node:test";
import { invoiceRows, yearTotals } from "../../src/ui/billing-archive/invoice-year.ts";

const nb = " ";
const direct = (month: string, totalMinor: string) => ({
  kind: "calculated_direct" as const, month, contractId: "deal", versionId: "v", currency: "EUR", lines: [], compensations: [],
  servicesMinor: totalMinor, compensationMinor: "0", totalMinor,
});
const close = (month: string, version: number, totalMinor: string) => ({
  contractId: "deal", month, version, digest: "a".repeat(64), closedBy: "owner", closedAt: `${month}-28T10:00:00Z`,
  confirmationId: null, calculation: direct(month, totalMinor),
});
const doc = (month: string, version: number, kind: "issued" | "signed", revision: number, number = "7") => ({
  contractId: "deal", month, version, revision, kind, name: `${kind}.pdf`, number, issuedOn: "2026-12-02",
  channel: "Makosh Ledger", reference: "R", sha256: "b".repeat(64), bytes: 3, recordedBy: "owner", recordedAt: "2026-12-02T10:00:00Z",
});
const ready = <T,>(value: T) => ({ status: "ready" as const, value });
const imported = (year: number, number: number, period: string, minor: string, currency: "EUR" | "GBP" = "EUR") =>
  ({ archive: "mactower", year, number, period, minor, currency, sha256: "c".repeat(64) });

test("строки года: исходящие из закрытых расчётов и архив MacTower в одной таблице", () => {
  const rows = invoiceRows({
    year: 2026, issuedArchive: "ledger-issued",
    outgoing: [
      { close: close("2026-11", 2, "717500"), documents: ready([doc("2026-11", 2, "issued", 1), doc("2026-11", 2, "signed", 3)]) },
      { close: close("2026-11", 1, "700000"), documents: ready([]) },
      { close: close("2026-10", 1, "592000"), documents: ready([]) },
    ],
    imported: [imported(2026, 5, "2026-09", "472000"), imported(2026, 4, "2026-08", "22000", "GBP"), imported(2025, 9, "2025-12", "1000")],
    balances: new Map([
      ['["ledger-issued",2026,7]', { paidMinor: "717500", remainingMinor: "0" }],
      ['["mactower",2026,5]', { paidMinor: "100000", remainingMinor: "372000" }],
    ]),
  });
  assert.deepEqual(rows.map(row => [row.period, row.number, row.date, row.amount, row.state, row.source]), [
    ["Ноябрь 2026", "7", "02.12.2026", `7${nb}175,00${nb}€`, "Оплачен", "Ledger"],
    ["Октябрь 2026", "—", "—", `5${nb}920,00${nb}€`, "Не выставлен", "Ledger"],
    ["Сентябрь 2026", "5", "—", `4${nb}720,00${nb}€`, "Оплачен частично", "MacTower"],
    ["Август 2026", "4", "—", `220,00${nb}£`, "Архив MacTower", "MacTower"],
  ]);
  // «Открыть» opens the signed original, then the issued one, then the draft; MacTower opens its archive PDF.
  assert.deepEqual(rows.map(row => row.open), [
    { kind: "original", key: { contractId: "deal", month: "2026-11", version: 2, revision: 3 } },
    { kind: "draft", key: { contractId: "deal", month: "2026-10", version: 1 } },
    { kind: "imported", invoice: imported(2026, 5, "2026-09", "472000") },
    { kind: "imported", invoice: imported(2026, 4, "2026-08", "22000", "GBP") },
  ]);
  // As before, an issued invoice accepts a signed original again, even when one is attached.
  assert.deepEqual(rows.map(row => row.attach ?? null), ["sign", "issue", null, null]);
});

test("итог года по валютам: выставленные и архивные счета, без невыставленных расчётов", () => {
  const rows = invoiceRows({
    year: 2026, issuedArchive: "ledger-issued",
    outgoing: [
      { close: close("2026-11", 1, "717500"), documents: ready([doc("2026-11", 1, "issued", 1)]) },
      { close: close("2026-10", 1, "592000"), documents: ready([]) },
    ],
    imported: [imported(2026, 5, "2026-09", "472000"), imported(2026, 4, "2026-08", "22000", "GBP")],
    balances: new Map(),
  });
  assert.deepEqual(rows.map(row => [row.state, row.attach ?? null]), [["Выставлен", "sign"], ["Не выставлен", "issue"], ["Архив MacTower", null], ["Архив MacTower", null]]);
  assert.deepEqual(yearTotals(rows), [`11${nb}895,00${nb}€`, `220,00${nb}£`]);
  assert.deepEqual(yearTotals(invoiceRows({ year: 2024, issuedArchive: "x", outgoing: [], imported: [], balances: new Map() })), []);
});

test("аудит K1-12: счёт, выпущенный новым путём, — в «Счетах за год» с номером серии, остатком и в итоге; его месяц не «Не выставлен»", () => {
  const rows = invoiceRows({
    year: 2026, issuedArchive: "ledger-issued",
    outgoing: [{ close: close("2026-11", 1, "12500"), documents: ready([]) }],
    imported: [],
    balances: new Map(),
    ledger: [{ id: "manual:a", reference: "DEAL/2026/1", issuedOn: "2026-12-01", period: "2026-11", months: ["2026-11"], totalMinor: "12500",
      currency: "EUR", state: "Оплачен" }],
  });
  assert.deepEqual(rows.map(row => [row.period, row.number, row.date, row.amount, row.state, row.source, row.invoice]), [
    ["Ноябрь 2026", "DEAL/2026/1", "01.12.2026", `125,00${nb}€`, "Оплачен", "Ledger", true]]);
  assert.deepEqual(yearTotals(rows), [`125,00${nb}€`]);
});
