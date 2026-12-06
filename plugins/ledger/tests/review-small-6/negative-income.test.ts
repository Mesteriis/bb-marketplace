// Small slice 6, the parent's addendum: by devengo a year whose income is a negative correction alone (a rectifying invoice
// of 2027 to an invoice of 2026, nothing else in 2027) made model 100 and the 130 target fail on their answer check
// (`invalid_output`: the income was a figure without sign). A negative income of the activity (rendimiento negativo) is a
// normal case: shown as it is, with a note. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { rectify, recordFiling } from "../settlements/filing.ts";

test("начисление: в 2027 только исправление −3,00 счёта 2026 — модель 100 и цель 130 отвечают доходом −3,00 и заметкой", async t => {
  const stand = await settlementStand(t, [], "2026-11-11T10:00:00Z");
  for (const year of [2026, 2027]) await stand.call("irpf.saveSettings", { ...defaultSettings(year), incomeCriterion: "accrual" });
  const invoice = await stand.issue("2026-11-11", [{ description: "Работы", minor: "152894", vat: "eu_b2b" }]);
  await stand.travel("2027-01-20");
  await recordFiling(stand.call, "303", 2026, 4, "2027-01-20");
  await stand.travel("2027-01-28");
  await rectify(stand, invoice.id, "2027-01-28", "-300");
  await stand.travel("2027-04-05");
  // Was: both refused — «rpc output validation failed».
  const annual = await stand.call("irpf.annual", { year: 2027 });
  const target = (await stand.call("cashflow.view")).taxTarget;
  const note = "Доход деятельности за 2027 год отрицательный: −3,00 € (rendimiento negativo — так бывает, когда в году есть только исправления "
    + "прежних счетов). Показан как есть.";
  assert.deepEqual({ annual: [annual.incomeMinor, annual.notes.filter((row: string) => row.startsWith("Доход деятельности за"))],
    target: [target.year, target.incomeMinor, target.notes.filter((row: string) => row.startsWith("Доход деятельности за"))] },
  { annual: ["-300", [note]], target: [2027, "-300", [note]] });
});
