// K3c-3, the tails of K3c-1's review (r2): a move of an expense's date is one line per action and names both dates; «подан»
// is what the action's declaration holds — 303/349 the invoices and IVA, 130 the IRPF income and expenses (spec §6.4,
// «Что держит декларация»): a quarter with only 130, only 303, only 349 filed. Literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { expenseEditVerdict, periodGate } from "../../src/core/periods/gate.ts";
import type { PeriodSources } from "../../src/core/periods/state.ts";

type Sources = Pick<PeriodSources, "closedYears" | "filings" | "archive" | "quarterCloses">;
// 2026 as in K3c-1's literals: I filed by 303, II by 130 (in the archive), III closed without filing on 05.10.2026, IV open.
const world: Sources = {
  closedYears: [{ year: 2025, reason: "closed", on: "2026-03-01" }],
  filings: [{ model: "303", year: 2026, quarter: 1, provisional: false, on: "2026-04-15", amendments: 0 },
    { model: "130", year: 2026, quarter: 2, provisional: false, on: "2026-07-15", amendments: 0 }],
  archive: [{ model: "130", year: 2026, quarter: 2 }],
  quarterCloses: [{ year: 2026, quarter: 3, on: "2026-10-05" }],
};
// 2027: I only 303, II only 130, III only 349, IV open.
const only: Sources = {
  closedYears: [], archive: [], quarterCloses: [],
  filings: [{ model: "303", year: 2027, quarter: 1, provisional: false, on: "2027-04-15", amendments: 0 },
    { model: "130", year: 2027, quarter: 2, provisional: false, on: "2027-07-15", amendments: 0 },
    { model: "349", year: 2027, quarter: 3, provisional: false, on: "2027-10-15", amendments: 0 }],
};

test("перенос даты внутри поданного квартала — одна строка, обе даты названы", () => {
  assert.deepEqual(expenseEditVerdict(world, "2026-05-20", "2026-05-25"), { day: "2026-05-20", action: "expense.move", verdict: { state: "filed", kind: "refuse",
    period: "II квартал 2026", path: "Сторно и новая запись",
    text: "II квартал 2026 подан (130): перенос даты расхода с 20.05.2026 на 25.05.2026 не меняет его — сторно в открытом периоде и новая запись своей датой." } });
});

test("перенос из поданного в открытый и из открытого в закрытый — одна строка, обе даты; внутри открытого — нет", () => {
  assert.equal(expenseEditVerdict(world, "2026-05-20", "2026-11-10")?.verdict.text,
    "II квартал 2026 подан (130): перенос даты расхода с 20.05.2026 на 10.11.2026 не меняет его — сторно в открытом периоде и новая запись своей датой.");
  assert.deepEqual([expenseEditVerdict(world, "2026-11-10", "2026-08-14")?.day, expenseEditVerdict(world, "2026-11-10", "2026-08-14")?.verdict.text], ["2026-08-14",
    "III квартал 2026 закрыт владельцем 05.10.2026: перенос даты расхода с 10.11.2026 на 14.08.2026 не меняет его. Переоткройте квартал в «Периодах» или запишите датой открытого периода (с 01.10.2026)."]);
  assert.equal(expenseEditVerdict(world, "2026-11-10", "2026-11-12"), null);
  // The sum, not the day: an edit of its day (a storno in a filed quarter).
  assert.deepEqual([expenseEditVerdict(world, "2026-05-20", "2026-05-20")?.action, expenseEditVerdict(world, "2026-05-20", "2026-05-20")?.verdict.kind], ["expense.edit", "storno"]);
});

test("выпуск счёта: подан тем, что держит счета — 303 или 349 (как F3); квартал только со 130 для счёта открыт", () => {
  assert.equal(periodGate(only, "2027-02-10", "invoice.issue").text, "I квартал 2027 подан (303): счёт выпускается датой открытого периода — не раньше 01.04.2027.");
  assert.deepEqual([periodGate(only, "2027-05-10", "invoice.issue").state, periodGate(only, "2027-05-10", "invoice.issue").kind], ["open", "allow"]);
  assert.equal(periodGate(only, "2027-08-10", "invoice.issue").text, "III квартал 2027 подан (349): счёт выпускается датой открытого периода — не раньше 01.10.2027.");
});

test("отвязка и зачёт: подан тем, что держит доход IRPF — 130; кварталы только с 303 или 349 для них открыты", () => {
  assert.equal(periodGate(only, "2027-02-10", "payment.date").kind, "allow");
  assert.equal(periodGate(only, "2027-05-10", "payment.date").text, "II квартал 2027 подан (130): отвязка или зачёт датой 10.05.2027 не меняет его — датируйте не раньше 01.07.2027.");
  assert.equal(periodGate(only, "2027-08-10", "payment.date").kind, "allow");
});

test("расход: держат 303 (IVA) и 130 (IRPF) — поздняя запись с названной декларацией; квартал только с 349 открыт", () => {
  // II holds expenses too (130): the first open day for an expense is after it.
  assert.equal(periodGate(only, "2027-02-10", "expense.create").text,
    "I квартал 2027 подан (303): расход датой 10.02.2027 записывается поздней записью в открытом периоде (с 01.07.2027) с отметкой своего квартала.");
  assert.equal(periodGate(only, "2027-05-10", "expense.create").text,
    "II квартал 2027 подан (130): расход датой 10.05.2027 записывается поздней записью в открытом периоде (с 01.07.2027) с отметкой своего квартала.");
  assert.equal(periodGate(only, "2027-08-10", "expense.create").kind, "allow");
});

test("день закрытия — по поясу Ledger из сервера, не зашитый Мадрид: пояс UTC, закрытие в 22:30 UTC 05.10 — «закрыт владельцем 05.10.2026»", async t => {
  const { settlementStand } = await import("../settlements/fixture.ts");
  const { dryLines } = await import("../../src/adapters/bb/periods/dry.ts");
  const plugin = (await import("../../server.ts")).default;
  const s = await settlementStand(t, [], "2026-10-05T22:30:00Z");
  await s.call("registry.update", { kind: "business", id: "biz", name: "Синтетический предприниматель", taxId: "X1234567L",
    address: "Calle Sintética 1, 46001 València", timeZone: "UTC" });
  // The zone is the server's, taken at the start (as every day of Ledger): the plugin restarts with it.
  const started = await (s as any).harness.lifecycle.reload((next: any) => plugin(next));
  t.after(() => started.harness.lifecycle.dispose());
  const token = (await (await started.harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}" })).json()).token;
  const call = (method: string, input: object = {}) => started.harness.behavior.callRpc(method, { token, ...input }) as Promise<any>;
  const preview = await call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: preview.token });
  await call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "z1", supplier: "SYNTHTOOLS SL", category: "other", date: "2026-08-14",
    minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  assert.deepEqual(dryLines(started.bb.storage.database() as any).filter(row => row.action === "expense.create").map(row => row.text),
    ["III квартал 2026 закрыт владельцем 05.10.2026: расход датой 14.08.2026 не меняет его. Переоткройте квартал в «Периодах» или запишите датой открытого периода (с 01.10.2026)."]);
});
