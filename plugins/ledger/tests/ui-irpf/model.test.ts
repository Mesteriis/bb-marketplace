import assert from "node:assert/strict";
import { test } from "node:test";
import { annualResult, euroField, euroText, groupHint, groupOptions, settingsDraft, settingsOf } from "../../src/ui/irpf/model.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";

test("поля сумм: пусто — 0, «1 234,56» — центы, отрицательное и мусор — нет", () => {
  assert.deepEqual(["", "1 234,56", "3000", "-5", "abc"].map(euroField), ["0", "123456", "300000", null, null]);
  assert.deepEqual(["0", "5", "123456", "281785"].map(euroText), ["0,00", "0,05", "1 234,56", "2 817,85"]);
});

test("решения года: ставка 19/20 или нет; Россия — доход, налог и источник вместе", () => {
  const draft = settingsDraft(defaultSettings(2027));
  assert.deepEqual(settingsOf(2027, { ...draft, rate: "19" }, "needs_review"),
    { year: 2027, advanceRatePercent: 19, withholdingMinor: "0", foreign: null, review: "needs_review" });
  assert.equal(settingsOf(2027, { ...draft, income: "20 000" }, "needs_review"), "Доход из России: укажите доход и налог в EUR.");
  assert.equal(settingsOf(2027, { ...draft, income: "20 000", tax: "0" }, "needs_review"), "Доход из России: укажите источник сумм.");
  assert.deepEqual(settingsOf(2026, { ...draft, income: "20 000", tax: "2 600", source: "2-НДФЛ" }, "needs_review"),
    { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: { incomeMinor: "2000000", taxMinor: "260000", source: "2-НДФЛ" },
      review: "needs_review" });
  assert.equal(settingsOf(2026, { ...draft, withholding: "x" }, "needs_review"), "Удержания: введите сумму, например 1 234,56.");
});

test("группы таблицы: подпись с коэффициентом и сроком", () => {
  assert.equal(groupOptions.find(row => row.id === "information")?.label, "5 · Компьютеры и программы — 26 %");
  assert.equal(groupHint("information"), "Equipos para tratamiento de la información y sistemas y programas informáticos — 26 %, до 10 лет");
});

test("итог 100: к доплате, к возврату, не считается", () => {
  const base = { resultMinor: "243540", status: "estimated" } as never;
  assert.deepEqual(annualResult(base), { value: "2\u00a0435,40\u00a0€", note: "к доплате", tone: "warning" });
  assert.deepEqual(annualResult({ resultMinor: "-281785", status: "estimated" } as never), { value: "2\u00a0817,85\u00a0€", note: "к возврату", tone: "success" });
  assert.deepEqual(annualResult({ resultMinor: null, status: "non_resident" } as never),
    { value: "не считается", note: "не резидент Испании", tone: "warning" });
});

test("модель 100: строка радара — взятые в работу и ожидающие вычеты, оценка агента; субсидии, упущенные и решённые — нет", async () => {
  const { radarDeductionLines } = await import("../../src/ui/irpf/model.ts");
  const view = (title: string, kind: string, place: string, minor: string | null, period = "2026") =>
    ({ place, opportunity: { id: title, title, kind, period, benefit: { minor, text: "по профилю" }, missingConditions: title.includes("аренду") ? ["Залог"] : [] } });
  const lists = {
    queue: [view("Вычет за аренду (синтетика)", "deduction_regional", "queue", "30000"), view("Субсидия (синтетика)", "subsidy", "queue", "90000")],
    inProgress: [view("Вычет за учёбу (синтетика)", "deduction_state", "in_progress", null)],
    missed: [view("Вычет прошлый (синтетика)", "deduction_state", "missed", "10000", "2025")],
    decided: [view("Вычет решённый (синтетика)", "deduction_state", "decided", "10000")],
  };
  const nb = "\u00a0";
  assert.deepEqual(radarDeductionLines(lists as never), [
    { id: "Вычет за учёбу (синтетика)", title: "Вычет за учёбу (синтетика)", state: "в работе", period: "2026", incomplete: false,
      estimate: "оценка агента: не оценено, Ledger не проверял" },
    { id: "Вычет за аренду (синтетика)", title: "Вычет за аренду (синтетика)", state: "ожидает решения", period: "2026", incomplete: true,
      estimate: `300,00${nb}€ — оценка агента, Ledger не проверял` },
  ]);
});

test("критерий признания доходов: по умолчанию «не задано», выбор сохраняется и читается обратно", () => {
  const draft = settingsDraft(defaultSettings(2026));
  assert.equal(draft.criterion, "");
  assert.equal("incomeCriterion" in (settingsOf(2026, draft, "needs_review") as object), false);
  assert.deepEqual(settingsOf(2026, { ...draft, criterion: "accrual" }, "needs_review"),
    { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review", incomeCriterion: "accrual" });
  assert.equal(settingsDraft({ ...defaultSettings(2026), incomeCriterion: "cash" }).criterion, "cash");
});

test("графы 06 и 13 модели 130: пустые поля — «не внесено»; суммы по кварталам и доход прошлого года читаются туда и обратно", () => {
  const draft = settingsDraft(defaultSettings(2026));
  assert.deepEqual([draft.quarters, draft.previous, draft.previousAmount], [["", "", "", ""], "", ""]);
  const plain = settingsOf(2026, draft, "needs_review") as object;
  assert.equal("withholdingQuartersMinor" in plain || "previousNet" in plain, false);
  assert.deepEqual(settingsOf(2026, { ...draft, quarters: ["", "150", "", ""], previous: "none" }, "needs_review"),
    { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review",
      withholdingQuartersMinor: ["0", "15000", "0", "0"], previousNet: { kind: "none" } });
  assert.deepEqual((settingsOf(2026, { ...draft, previous: "amount", previousAmount: "9 500" }, "needs_review") as { previousNet: unknown }).previousNet,
    { kind: "amount", minor: "950000" });
  assert.equal(settingsOf(2026, { ...draft, previous: "amount", previousAmount: "" }, "needs_review"), "Доход прошлого года: введите сумму, например 9 500,00.");
  assert.equal(settingsOf(2026, { ...draft, quarters: ["x", "", "", ""] }, "needs_review"), "Удержания I квартала: введите сумму, например 150,00.");
  const back = settingsDraft({ ...defaultSettings(2026), withholdingQuartersMinor: ["0", "15000", "0", "0"], previousNet: { kind: "amount", minor: "950000" } });
  assert.deepEqual([back.quarters, back.previous, back.previousAmount], [["", "150,00", "", ""], "amount", "9 500,00"]);
});

test("аудит, п. 5: доля дохода с удержанием прошлого года (ст. 109.1 RIRPF) — пусто «не внесена», «75» и «69,99» читаются туда и обратно", () => {
  const draft = settingsDraft(defaultSettings(2026));
  assert.equal(draft.share, "");
  assert.equal((settingsOf(2026, draft, "needs_review") as Record<string, unknown>).previousWithholdingShareBps, undefined);
  const own = settingsOf(2026, { ...draft, share: "75" }, "needs_review") as Exclude<ReturnType<typeof settingsOf>, string>;
  assert.equal(own.previousWithholdingShareBps, 7500);
  assert.equal(settingsDraft(own).share, "75,00");
  assert.equal((settingsOf(2026, { ...draft, share: "69,99" }, "needs_review") as typeof own).previousWithholdingShareBps, 6999);
  assert.equal(settingsOf(2026, { ...draft, share: "101" }, "needs_review"), "Доля дохода с удержанием: введите процент от 0 до 100, например 75,5.");
});
