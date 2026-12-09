// K3c-1: the period gate — the one rule of §6.4 (spec docs/specs/2026-12-08-period-close-design.md): by a day and an action
// of the autónomo, the state of its quarter (the same `levelStates` as «Периоды») and what K3c would do — allow, refuse,
// a late entry, a storno — with the text naming the closed date and the way out. Literals by hand, every cell.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compensationTaxDay, expenseEditVerdict, periodGate, type GateAction } from "../../src/core/periods/gate.ts";
import type { PeriodSources } from "../../src/core/periods/state.ts";

type Sources = Pick<PeriodSources, "closedYears" | "filings" | "archive" | "quarterCloses">;
const none: Sources = { closedYears: [], filings: [], archive: [], quarterCloses: [] };
// 2025 closed by the owner; 2026: I filed by 303, II filed by 130 in the archive, III closed without filing on 05.10.2026; IV open.
// 2024: a model 100 in the archive.
const world: Sources = {
  closedYears: [{ year: 2025, reason: "closed", on: "2026-03-01" }],
  filings: [{ model: "303", year: 2026, quarter: 1, provisional: false, on: "2026-04-15", amendments: 0 },
    { model: "130", year: 2026, quarter: 2, provisional: false, on: "2026-07-15", amendments: 0 }],
  archive: [{ model: "130", year: 2026, quarter: 2 }, { model: "100", year: 2024, quarter: null }],
  quarterCloses: [{ year: 2026, quarter: 3, on: "2026-10-05" }],
};
const actions: GateAction[] = ["expense.create", "expense.edit", "expense.move", "expense.classify", "expense.marks", "asset.save", "invoice.issue", "invoice.rate",
  "payment.bind", "payment.date", "rule.save"];

test("матрица §6.4: открыт / закрыт без подачи / подан / закрыт годом — вид ответа по каждому действию", () => {
  const days = { open: "2026-11-10", closed: "2026-08-14", filed: "2026-05-20", closed_year: "2025-06-01" } as const;
  const kinds = Object.fromEntries(actions.map(action => [action, Object.values(days).map(day => periodGate(world, day, action).kind)]));
  assert.deepEqual(kinds, {
    "expense.create": ["allow", "refuse", "late", "refuse"],
    "expense.edit": ["allow", "refuse", "storno", "refuse"],
    "expense.move": ["allow", "refuse", "refuse", "refuse"],
    "expense.classify": ["allow", "refuse", "storno", "refuse"],
    "expense.marks": ["allow", "refuse", "refuse", "refuse"],
    "asset.save": ["allow", "refuse", "refuse", "refuse"],
    // K3c-3: II has only 130 filed — it does not hold invoices (F3: 303 and 349), the issue is open there.
    "invoice.issue": ["allow", "refuse", "allow", "refuse"],
    // K3c-3.1: by cash (no decision of the year) a rate does not move the income a filed 130 holds — open in II.
    "invoice.rate": ["allow", "refuse", "allow", "refuse"],
    "payment.bind": ["allow", "refuse", "late", "refuse"],
    "payment.date": ["allow", "refuse", "refuse", "refuse"],
    "rule.save": ["allow", "refuse", "refuse", "refuse"],
  });
  assert.deepEqual(Object.values(days).map(day => periodGate(world, day, "expense.create").state), ["open", "closed", "filed", "closed_year"]);
});

test("тексты: закрытая дата, первый открытый день и путь исправления", () => {
  assert.deepEqual(periodGate(world, "2026-08-14", "expense.create"), { state: "closed", kind: "refuse", period: "III квартал 2026", path: "Переоткрыть квартал",
    text: "III квартал 2026 закрыт владельцем 05.10.2026: расход датой 14.08.2026 не меняет его. Переоткройте квартал в «Периодах» или запишите датой открытого периода (с 01.10.2026)." });
  assert.deepEqual(periodGate(world, "2026-05-20", "expense.create"), { state: "filed", kind: "late", period: "II квартал 2026", path: "Поздняя запись",
    text: "II квартал 2026 подан (130): расход датой 20.05.2026 записывается поздней записью в открытом периоде (с 01.10.2026) с отметкой своего квартала." });
  assert.deepEqual(periodGate(world, "2026-02-03", "expense.edit"), { state: "filed", kind: "storno", period: "I квартал 2026", path: "Сторно",
    text: "I квартал 2026 подан (303): правка расхода датой 03.02.2026 не меняет его — исправление сторно в открытом периоде со ссылкой на документ; поданное исправляется rectificativa." });
  // By devengo the invoice's rate moves the income of the filed 130 (K3c-3.1).
  assert.deepEqual(periodGate({ ...world, criteria: [{ year: 2026, criterion: "accrual" }] }, "2026-05-20", "invoice.rate"), { state: "filed", kind: "refuse", period: "II квартал 2026", path: "Rectificativa",
    text: "II квартал 2026 подан (130): курс счёта датой 20.05.2026 не меняет его — поданное исправляется rectificativa." });
  // Inside F11's closed dates (through 30.06.2026) an asset gets F11's words (K3c-1 review, item 2).
  assert.deepEqual(periodGate(world, "2025-06-01", "asset.save"), { state: "closed_year", kind: "refuse", period: "2025 год", path: "Датой открытого периода",
    text: "Период по 30.06.2026 закрыт (поданы декларации или год закрыт): средство с датой 01.06.2025 не добавить и не изменить — вычеты закрытого периода не меняются." });
  assert.deepEqual(periodGate(world, "2025-06-01", "invoice.rate"), { state: "closed_year", kind: "refuse", period: "2025 год", path: "Открыть год",
    text: "2025 год закрыт: курс счёта датой 01.06.2025 не меняет его. Откройте год заново в «IRPF»." });
  assert.deepEqual(periodGate(world, "2024-03-01", "invoice.rate"), { state: "closed_year", kind: "refuse", period: "2024 год", path: "Complementaria",
    text: "Модель 100 за 2024 подана: курс счёта датой 01.03.2024 не меняет её — исправление поданной декларации (complementaria) делается вне Ledger." });
  // K3c-3: a payment is held by 130; I 2026 has only 303 — open for it, the first open day is 01.01.2026.
  assert.deepEqual(periodGate(world, "2024-03-01", "payment.date"), { state: "closed_year", kind: "refuse", period: "2024 год", path: "Датой открытого периода",
    text: "Модель 100 за 2024 подана: отвязка или зачёт датой 01.03.2024 не меняет её — датируйте не раньше 01.01.2026." });
  assert.deepEqual(periodGate(world, "2026-11-10", "expense.edit"), { state: "open", kind: "allow", period: "IV квартал 2026", path: null, text: null });
});

test("границы: 30.09 — III (закрыт), 01.10 — IV (открыт); 31.12.2025 — закрытый год, 01.01.2026 — I (подан); первый открытый день — после подряд закрытых", () => {
  assert.deepEqual(["2026-09-30", "2026-10-01", "2025-12-31", "2026-01-01"].map(day => [periodGate(world, day, "invoice.issue").state, periodGate(world, day, "invoice.issue").period]),
    [["closed", "III квартал 2026"], ["open", "IV квартал 2026"], ["closed_year", "2025 год"], ["filed", "I квартал 2026"]]);
  // I filed, II filed, III closed — the first open day after I is 01.10.2026, not 01.04.
  assert.match(periodGate(world, "2026-01-15", "expense.create").text!, /\(с 01\.10\.2026\)/u);
});

test("без заморозок всё открыто; 349 сама квартал не подаёт", () => {
  assert.equal(periodGate(none, "2026-05-20", "expense.edit").kind, "allow");
  assert.equal(periodGate({ ...none, filings: [{ model: "349", year: 2026, quarter: 2, provisional: false, on: "2026-07-20", amendments: 0 }] }, "2026-05-20", "expense.edit").kind, "allow");
});

test("проверка K3c-1, п. 1: отвязка, зачёт, исправление регистра — «датой не раньше первого открытого дня» и в закрытом, и в поданном", () => {
  assert.deepEqual(periodGate(world, "2026-08-14", "payment.date"), { state: "closed", kind: "refuse", period: "III квартал 2026", path: "Датой открытого периода",
    text: "III квартал 2026 закрыт владельцем 05.10.2026: отвязка или зачёт датой 14.08.2026 не меняет его — датируйте не раньше 01.10.2026." });
  assert.deepEqual(periodGate(world, "2026-05-20", "payment.date"), { state: "filed", kind: "refuse", period: "II квартал 2026", path: "Датой открытого периода",
    text: "II квартал 2026 подан (130): отвязка или зачёт датой 20.05.2026 не меняет его — датируйте не раньше 01.10.2026." });
  assert.equal(periodGate(world, "2025-06-01", "payment.date").path, "Датой открытого периода");
});

test("проверка K3c-1, п. 2: выпуск счёта датой поданного квартала — текстом прежнего запрета F3; средство и правило порога в поданном 130 — текстом F11", () => {
  assert.deepEqual(periodGate(world, "2026-02-03", "invoice.issue"), { state: "filed", kind: "refuse", period: "I квартал 2026", path: "Датой открытого периода",
    text: "I квартал 2026 подан (303): счёт выпускается датой открытого периода — не раньше 01.04.2026." });
  assert.deepEqual(periodGate(world, "2026-08-14", "invoice.issue"), { state: "closed", kind: "refuse", period: "III квартал 2026", path: "Датой открытого периода",
    text: "III квартал 2026 закрыт владельцем 05.10.2026: счёт выпускается датой открытого периода — не раньше 01.10.2026, или переоткройте квартал в «Периодах»." });
  // F11 closes the dates through the latest filed 130 (II: 30.06.2026): its own words.
  assert.deepEqual(periodGate(world, "2026-05-20", "asset.save"), { state: "filed", kind: "refuse", period: "II квартал 2026", path: "Датой открытого периода",
    text: "Период по 30.06.2026 закрыт (поданы декларации или год закрыт): средство с датой 20.05.2026 не добавить и не изменить — вычеты закрытого периода не меняются." });
  assert.deepEqual(periodGate(world, "2026-05-20", "rule.save"), { state: "filed", kind: "refuse", period: "II квартал 2026", path: "Применить с даты",
    text: "Период по 30.06.2026 закрыт (поданы декларации): версия с 20.05.2026 изменила бы его вычеты. Укажите «применить с даты» не раньше 01.07.2026." });
});

test("проверка K3c-1, п. 3: перенос даты расхода — отказ (не сторно) в поданном и закрытом; правка без переноса в поданном — сторно", () => {
  assert.deepEqual(periodGate(world, "2026-05-20", "expense.move"), { state: "filed", kind: "refuse", period: "II квартал 2026", path: "Сторно и новая запись",
    text: "II квартал 2026 подан (130): перенос даты расхода датой 20.05.2026 не меняет его — сторно в открытом периоде и новая запись своей датой." });
  assert.equal(periodGate(world, "2026-08-14", "expense.move").path, "Переоткрыть квартал");
  assert.equal(periodGate(world, "2026-11-10", "expense.move").kind, "allow");
  assert.equal(periodGate(world, "2026-05-20", "expense.edit").kind, "storno");
});

test("проверка K3c-1, п. 3: писатель расхода — перенос даты (старый и новый день) или правка без переноса; строки по четырём случаям", () => {
  // K3c-3 (review r2): one verdict per action.
  const lines = (was: string, day: string) => {
    const found = expenseEditVerdict(world, was, day);
    return found ? [`${found.verdict.kind} ${found.verdict.path} ${found.verdict.period}`] : [];
  };
  assert.deepEqual(lines("2026-05-20", "2026-11-10"), ["refuse Сторно и новая запись II квартал 2026"]);
  assert.deepEqual(lines("2026-11-10", "2026-05-20"), ["refuse Сторно и новая запись II квартал 2026"]);
  assert.deepEqual(lines("2026-05-20", "2026-05-25"), ["refuse Сторно и новая запись II квартал 2026"]);
  assert.deepEqual(lines("2026-11-10", "2026-11-12"), []);
  // From a quarter closed without filing (III) into the open IV: refused, the way out is to reopen.
  assert.deepEqual(lines("2026-08-14", "2026-11-10"), ["refuse Переоткрыть квартал III квартал 2026"]);
  // The sum, the share or the supplier changed, the day did not: a storno, not a refusal.
  assert.deepEqual(lines("2026-05-20", "2026-05-20"), ["storno Сторно II квартал 2026"]);
  assert.equal(expenseEditVerdict(world, undefined, "2026-05-20")?.action, "expense.edit");
});

test("проверка K3c-1, п. 4: день, чей IRPF меняет отметка компенсации — только «компенсировано вне счёта»", () => {
  assert.equal(compensationTaxDay({ state: "none" }, "2026-05-20"), null);
  assert.equal(compensationTaxDay({ state: "due", clientId: "c" }, "2026-05-20"), null);
  assert.equal(compensationTaxDay({ state: "invoiced", clientId: "c", invoice: { contractId: "k", month: "2026-05" } }, "2026-05-20"), null);
  assert.equal(compensationTaxDay({ state: "settled", clientId: "c", settledOn: "2026-06-02", invoice: { contractId: "k", month: "2026-05" }, automatic: true }, "2026-05-20"), null);
  // Received in the expense's year: the expense's own day nets to 0.
  assert.equal(compensationTaxDay({ state: "settled", clientId: "c", settledOn: "2026-12-31", automatic: false }, "2026-05-20"), "2026-05-20");
  // Received the next year: the expense stands, a negative row on the day received (art. 28.1 LIRPF).
  assert.equal(compensationTaxDay({ state: "settled", clientId: "c", settledOn: "2027-01-04", automatic: false }, "2026-05-20"), "2027-01-04");
});
