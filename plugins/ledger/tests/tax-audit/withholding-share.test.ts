// Tax audit of 10.12.2026, item 5: art. 109.1 RIRPF — a professional is not obliged to pay model 130 when at least 70 %
// of the activity's income of the year before was subject to withholding (AEAT, instructions of model 130). The share is
// read from the issued book of the year before (an invoice with the client's IRPF retention); without that year in
// Ledger — the owner's field in «Решения года»; without either — 0 %, as before, said. Exemption is no ban: the year's
// IRPF stays in the annual estimate. Literals from the norm, never counted by the code under test. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CashflowView } from "../../src/core/cashflow/contract.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";

const spanish = { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999", taxKind: "es_business",
  address: "Calle Sintética 2, 46002 València" };
const retained = { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, irpfRetention: "15" };
const normal = { territory: "common", rule: "irpf-direct", method: "normal", activity: "professional" };

/**
 * Estimación directa normal from 2025, criterion devengo both years; 2025: `plain` without retention (a German client),
 * `withheld` with 15 % (a Spanish one); 2026: an invoice of 10 000 € on 01.03 — the first quarter's profit 10 000 €.
 */
async function firstQuarter(t: Parameters<typeof settlementStand>[0], plain: string | null, withheld: string | null, owner?: number, startsOn = "2025-01-01") {
  const s = await settlementStand(t, [], "2025-02-03T10:00:00Z");
  await s.call("taxPlanning.saveProfile", { id: "irpf", taxpayerId: "biz", startsOn, endsBefore: null,
    regime: normal, verification: null });
  await s.call("irpf.saveSettings", { ...defaultSettings(2025), incomeCriterion: "accrual" });
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual", previousNet: startsOn < "2026-01-01" ? { kind: "amount", minor: "3000000" } : { kind: "none" },
    ...owner === undefined ? {} : { previousWithholdingShareBps: owner } });
  if (plain) await s.issue("2025-02-03", [{ description: "Работы без удержания", minor: plain }]);
  await s.call("registry.update", spanish);
  await s.call("registry.update", retained);
  if (withheld) await s.issue("2025-02-03", [{ description: "Работы с удержанием", minor: withheld, vat: "domestic", rate: "21" }]);
  await s.travel("2026-03-02");
  await s.issue("2026-03-02", [{ description: "Работы I квартала", minor: "1000000", vat: "domestic", rate: "21" }]);
  await s.travel("2026-04-10");
  const view = await s.call<CashflowView>("cashflow.view");
  return { s, first: view.taxTarget.quarters[0], notes: view.taxTarget.notes };
}

test("аудит, п. 5: прибыль 2025 — 30 000 €, 80 % дохода с удержанием, прибыль I квартала 10 000 € → обязательного аванса нет (было 2 000 €); "
  + "годовая оценка сохраняет налог", async t => {
  const { s, first, notes } = await firstQuarter(t, "600000", "2400000");
  assert.deepEqual([first.accruedMinor, first.state], ["0", "nothing"]);
  assert.deepEqual(notes.filter(row => row.startsWith("Обязательного аванса 130 нет")), [
    "Обязательного аванса 130 нет: 80,00 % дохода деятельности 2025 — с удержанием IRPF (не меньше 70 %, ст. 109.1 RIRPF; доля по книге выданных счетов 2025). "
    + "Платить аванс можно по желанию; налог года остаётся в годовой декларации."]);
  // Model 100 of 2026 to this day: the income 10 000 € less nothing, no advance deducted — the tax is not lost. The
  // general base 10 000 − personal minimum 5 550 (art. 57 LIRPF); state 9,5 % of 10 000 = 950 − 9,5 % of 5 550 = 527,25
  // → 422,75; Catalonia 9,5 % of 10 000 = 950 − 9,5 % of 5 550 = 527,25 → 422,75; cuota 845,50, advances 0.
  const annual = await s.call("irpf.annual", { year: 2026 });
  assert.deepEqual([annual.advancesMinor, annual.resultMinor], ["0", "84550"]);
});

test("аудит, п. 5, граница: ровно 70 % дохода с удержанием — освобождён", async t => {
  const { first } = await firstQuarter(t, "900000", "2100000");
  assert.deepEqual([first.accruedMinor, first.state], ["0", "nothing"]);
});

test("аудит, п. 5, граница: 69,99 % дохода с удержанием — аванс 20 % от 10 000 € = 2 000 €", async t => {
  const { first } = await firstQuarter(t, "900300", "2099700");
  assert.equal(first.accruedMinor, "200000");
});

test("аудит, п. 5: 2025 нет в Ledger — доля из «Решений года» (75 %) освобождает", async t => {
  const own = await firstQuarter(t, null, null, 7500);
  assert.equal(own.first.accruedMinor, "0");
});

test("аудит, п. 5: 2025 нет в Ledger и доля не внесена — 0 %, аванс 2 000 € и заметка", async t => {
  const none = await firstQuarter(t, null, null);
  assert.equal(none.first.accruedMinor, "200000");
  assert.ok(none.notes.includes("Доля дохода с удержанием IRPF за 2025 неизвестна: в Ledger нет выданных счетов 2025 — считается 0 %, аванс 130 обязателен. "
    + "При доле не меньше 70 % (ст. 109.1 RIRPF) аванса нет — укажите долю в «IRPF» → «Решения года»."), none.notes.join("\n"));
});

test("аудит, п. 5, начало деятельности (ст. 109.1 RIRPF: доля — по доходу самого квартала): с 01.01.2026, доход I квартала весь с удержанием — аванса нет", async t => {
  const { first, notes } = await firstQuarter(t, null, null, undefined, "2026-01-01");
  assert.equal(first.accruedMinor, "0");
  assert.ok(notes.includes("Обязательного аванса 130 за I квартал нет: начало деятельности в 2026 — 100,00 % дохода квартала с удержанием IRPF "
    + "(не меньше 70 %, ст. 109.1 RIRPF). Платить аванс можно по желанию; налог года остаётся в годовой декларации."), notes.join("\n"));
});
