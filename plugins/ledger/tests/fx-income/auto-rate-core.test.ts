// Small slice 15: when Ledger puts no rate in by itself, and why (literals from the dispatch; synthetic data).
import assert from "node:assert/strict";
import { test } from "node:test";
import { autoSaleRate, type AutoRateFacts } from "../../src/core/spain-tax/auto-rate.ts";

const usd: AutoRateFacts = { currency: "USD", devengo: "2026-10-31", today: "2026-11-25", contour: "autonomo",
  coverage: { from: "2021-11-25", through: "2026-11-24" }, unpublished: false,
  quotes: [{ day: "2026-10-29", value: "1.1000" }, { day: "2026-10-30", value: "1.1172" }], frozen: null };

test("испанский контур, история покрывает день: 1,1172 USD за 1 EUR от 30.10.2026, источник — подставлен автоматически", () => {
  assert.deepEqual(autoSaleRate(usd), { kind: "set", rate: { rate: "1.1172", on: "2026-10-30", direction: "units_per_eur",
    source: "ЕЦБ, официальный справочный курс (cambio oficial, ст. 36 Ley 46/1998) — подставлен автоматически" } });
});

test("история ещё не дошла до дня операции — ждёт", () => {
  assert.deepEqual(autoSaleRate({ ...usd, coverage: { from: "2021-11-25", through: "2026-10-30" } }), { kind: "wait" });
  assert.deepEqual(autoSaleRate({ ...usd, coverage: null }), { kind: "wait" });
});

test("не подставляется: российский контур, валюта без ряда ЕЦБ, RUB, закрытый период — с причиной", () => {
  assert.deepEqual(autoSaleRate({ ...usd, contour: "employment" }), { kind: "skip", reason: "Счёт российского контура: курс ЕЦБ сам не подставляется." });
  assert.deepEqual(autoSaleRate({ ...usd, currency: "ARS", unpublished: true, quotes: [] }),
    { kind: "skip", reason: "ЕЦБ не публикует курс ARS: курс вводится вручную." });
  const rub = autoSaleRate({ ...usd, currency: "RUB", quotes: [] });
  assert.equal(rub.kind, "skip");
  assert.match((rub as { reason: string }).reason, /RUB/u);
  // Review of small slice 15, B: a quarter closed by the owner lets the rate in after a reopen; a filed one does not.
  assert.deepEqual(autoSaleRate({ ...usd, frozen: "IV квартал 2026 закрыт владельцем 20.11.2026: курс счёта датой 31.10.2026 не меняет его.", reopens: true }),
    { kind: "skip", frozen: true, reason: "IV квартал 2026 закрыт владельцем 20.11.2026: курс счёта датой 31.10.2026 не меняет его. После переоткрытия квартала курс подставится сам при следующей загрузке курсов." });
  assert.deepEqual(autoSaleRate({ ...usd, frozen: "IV квартал 2026 подан (303): курс счёта датой 31.10.2026 не меняет его — поданное исправляется rectificativa." }),
    { kind: "skip", frozen: true, reason: "IV квартал 2026 подан (303): курс счёта датой 31.10.2026 не меняет его — поданное исправляется rectificativa. Курс можно сохранить вручную в карточке счёта." });
});

test("за порогом в 14 дней — не подставлен, причина от предложения курса", () => {
  const far = autoSaleRate({ ...usd, quotes: [{ day: "2026-10-15", value: "1.1000" }] });
  assert.equal(far.kind, "skip");
  assert.match((far as { reason: string }).reason, /31\.10\.2026/u);
});
