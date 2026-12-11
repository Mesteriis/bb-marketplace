import assert from "node:assert/strict";
import { test } from "node:test";
import { compensationLines, expenseTotals, ledgerRows, savedMonth } from "../../src/ui/expense-reconciliation/expense-rows.ts";
import type { ExpenseLedgerRow } from "../../src/core/expenses/marks-contract.ts";

const nb = "\u00a0";
const expense = (projectId: string, id: string, date: string, minor: string, currency = "EUR") => ({
  projectId, id, supplier: `Поставщик ${id}`, category: "other", date, minor, currency, basis: `Основание ${id}`,
}) as const;
const original = { id: "a".repeat(64), projectId: "p", expenseId: "e1", kind: "invoice", name: "invoice.pdf", format: "application/pdf",
  size: 3, sha256: "a".repeat(64), provenance: { kind: "manual", verification: "manual" } } as const;
const invoice = { contractId: "deal", month: "2026-10" } as const;
const plain = { compensationNote: null, compensationWarning: null };
const rows: ExpenseLedgerRow[] = [
  { expense: expense("p", "e1", "2026-11-03", "12100"), originals: [original], spent: { account: "bank", operationId: "op" },
    compensation: { state: "none" }, locked: false, ...plain },
  { expense: expense("_general", "e2", "2026-11-20", "990000", "RUB"), originals: [], spent: null,
    compensation: { state: "due", clientId: "k" }, locked: false, ...plain },
  { expense: expense("p", "e3", "2026-10-21", "45000"), originals: [], spent: null,
    compensation: { state: "invoiced", clientId: "k", invoice }, locked: true, ...plain },
  { expense: expense("_general", "e4", "2026-11-21", "18000"), originals: [], spent: null,
    compensation: { state: "settled", clientId: "k", settledOn: "2026-11-25", automatic: false }, locked: false,
    compensationNote: "отдельным платежом 25.11.2026 — расход уменьшен на 180,00 €",
    compensationWarning: "отдельного поступления не видно: возможно, возмещение в составе счёта" },
  { expense: expense("q", "e5", "2026-09-02", "24000"), originals: [], spent: null,
    compensation: { state: "settled", clientId: "m", settledOn: "2026-11-25", invoice, automatic: true }, locked: true,
    compensationNote: "в счёте № DEAL/2026/10 за 10.2026 — расход вычитается, возмещение в доходе счёта", compensationWarning: null },
];
const clients = [{ id: "k", name: "Клиент К" }, { id: "m", name: "Клиент М" }];

// Old tails of the tax audit, item 5: «Потрачено» is a fact of the statement — an expense is paid when a bank debit is linked
// to it; without one the expense is still counted — paid in cash or by a client's card — its payment is only not linked
// to a statement debit: «без выписки» (old tails, move 3; by cash it counts on the invoice's day with the note).
test("таблица месяца: дата, поставщик, сумма, три отметки и действия по состоянию; новые сверху", () => {
  const table = ledgerRows({ rows, tab: "all", dueOnly: false, month: "2026-11", clients });
  assert.deepEqual(table.map(row => [row.date, row.supplier, row.amount, row.spent, row.invoice, row.compensation.label,
    row.compensation.client, row.actions]), [
    ["21.11.2026", "Поставщик e4", `180,00${nb}€`, "без выписки", false, "Компенсировано 25.11.2026", "Клиент К", ["revert", "edit"]],
    ["20.11.2026", "Поставщик e2", `9${nb}900,00${nb}₽`, "без выписки", false, "К компенсации", "Клиент К", ["settle", "revert", "edit"]],
    ["03.11.2026", "Поставщик e1", `121,00${nb}€`, "✓ выписка", true, "Не нужна", "", ["request", "edit"]],
  ]);
  assert.equal(table[2].original?.name, "invoice.pdf");
});

test("вкладки и фильтр «К компенсации»: ждущие возмещения траты любого месяца", () => {
  assert.deepEqual(ledgerRows({ rows, tab: "_general", dueOnly: false, month: "2026-11", clients }).map(row => row.id), ["e4", "e2"]);
  assert.deepEqual(ledgerRows({ rows, tab: "p", dueOnly: false, month: "2026-11", clients }).map(row => row.id), ["e1"]);
  const due = ledgerRows({ rows, tab: "all", dueOnly: true, month: "2026-11", clients });
  assert.deepEqual(due.map(row => [row.id, row.compensation.label, row.actions]), [
    ["e2", "К компенсации", ["settle", "revert", "edit"]],
    ["e3", "В счёте за октябрь 2026", ["settle"]],
  ]);
  const automatic = ledgerRows({ rows, tab: "q", dueOnly: false, month: "2026-09", clients });
  assert.deepEqual(automatic.map(row => [row.compensation.label, row.compensation.note, row.actions]),
    [["Компенсировано 25.11.2026", "оплата счёта по сверке", []]]);
});

test("срез 19: в строке траты — как учтено возмещение и, если видно, предупреждение", () => {
  const table = ledgerRows({ rows, tab: "all", dueOnly: false, month: "2026-11", clients });
  assert.deepEqual(table.filter(row => row.compensation.state === "settled").map(row => [row.id, row.compensation.tax, row.compensation.warning]),
    [["e4", "отдельным платежом 25.11.2026 — расход уменьшен на 180,00 €", "отдельного поступления не видно: возможно, возмещение в составе счёта"]]);
  const automatic = ledgerRows({ rows, tab: "q", dueOnly: false, month: "2026-09", clients });
  assert.deepEqual(automatic.map(row => [row.compensation.tax, row.compensation.warning ?? null]),
    [["в счёте № DEAL/2026/10 за 10.2026 — расход вычитается, возмещение в доходе счёта", null]]);
});

test("итог над таблицей: по клиентам, валюты раздельно", () => {
  assert.deepEqual(compensationLines([
    { clientId: "k", currency: "EUR", dueMinor: "120000", settledMinor: "69000" },
    { clientId: "k", currency: "RUB", dueMinor: "500000", settledMinor: "0" },
    { clientId: "m", currency: "EUR", dueMinor: "0", settledMinor: "24000" },
  ], clients, 2026), [
    `К компенсации Клиент К: 1${nb}200,00${nb}€, 5${nb}000,00${nb}₽ · Компенсировано в 2026: 690,00${nb}€`,
    `К компенсации Клиент М: 0,00${nb}€ · Компенсировано в 2026: 240,00${nb}€`,
  ]);
  assert.deepEqual(compensationLines([], clients, 2026), []);
});

test("итоги месяца по валютам отдельно: евро и рубли не складываются", () => {
  const table = ledgerRows({ rows, tab: "all", dueOnly: false, month: "2026-11", clients });
  assert.deepEqual(expenseTotals(table), [`9${nb}900,00${nb}₽`, `301,00${nb}€`]);
});

// An expense dated in another month moves the table to that month and says where it went.
test("расход другого месяца: таблица переходит на его месяц с плашкой", () => {
  assert.deepEqual(savedMonth("2026-10-30", "2026-11"), { month: "2026-10", notice: "Расход сохранён в октябре 2026." });
  assert.deepEqual(savedMonth("2027-05-02", "2026-11"), { month: "2027-05", notice: "Расход сохранён в мае 2027." });
  assert.equal(savedMonth("2026-11-02", "2026-11"), undefined);
});

test("IVA общей траты виден в строке под суммой", () => {
  const withVat = [{ ...rows[0], expense: { ...rows[0].expense, vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" } } }] as ExpenseLedgerRow[];
  const [row] = ledgerRows({ rows: withVat, tab: "all", dueOnly: false, month: "2026-11", clients });
  assert.equal(row.vat, `IVA 21 %: 21,00${nb}€ с базы 100,00${nb}€`);
  assert.equal(ledgerRows({ rows, tab: "p", dueOnly: false, month: "2026-11", clients })[0].vat, "");
});

test("форма траты: клиент траты всегда в списке «Компенсирует клиент», даже вне контекста", async () => {
  const { clientOptions } = await import("../../src/ui/expense-reconciliation/expense-rows.ts");
  const names = [{ id: "k", name: "Клиент К" }, { id: "m", name: "Клиент М" }];
  assert.deepEqual(clientOptions([{ id: "k", name: "Клиент К" }], "m", names),
    [{ id: "k", name: "Клиент К" }, { id: "m", name: "Клиент М" }]);
  assert.deepEqual(clientOptions([{ id: "k", name: "Клиент К" }], "k", names), [{ id: "k", name: "Клиент К" }]);
  assert.deepEqual(clientOptions([{ id: "k", name: "Клиент К" }], undefined, names), [{ id: "k", name: "Клиент К" }]);
});

test("форма траты: неизменённый клиент не отправляется, изменённый — отправляется", async () => {
  const { clientChange } = await import("../../src/ui/expense-reconciliation/expense-rows.ts");
  assert.equal(clientChange("m", "m"), undefined);
  assert.equal(clientChange(undefined, ""), undefined);
  assert.equal(clientChange("m", ""), null);
  assert.equal(clientChange("m", "k"), "k");
  assert.equal(clientChange(undefined, "k"), "k");
});
