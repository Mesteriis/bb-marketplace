import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogEntry, ruleCatalog, rulePathOf } from "../../src/core/radar/catalog.ts";
import { lawRules } from "../../src/core/irpf/low-value.ts";

test("реестр правил: величины берутся из модулей Ledger, путь — версия данных только у порога escaso valor", () => {
  const catalog = ruleCatalog();
  assert.deepEqual(catalog.map(row => [row.id, row.path]), [
    ["irpf.low-value", "versioned"],
    ["irpf.scale.state-2026", "code"],
    ["irpf.scale.catalonia-2026", "code"],
    ["irpf.personal-minimum-2026", "code"],
    ["irpf.joint-reduction", "code"],
    ["irpf.difficult-expenses", "code"],
    ["irpf.advance-130", "code"],
    ["spain-tax.vat-rates", "code"],
    ["reta.contributions", "info"],
    ["aeat.deadlines", "code"],
    ["spain-tax.invoice-regimes", "code"],
    ["tax-forecast.irpf-direct", "code"],
    ["tax-forecast.irpf-modules", "code"],
    ["tax-forecast.irpf-aeat", "code"],
    ["tax-forecast.irpf-annual", "code"],
    ["tax-forecast.vat-general", "code"],
    ["tax-forecast.vat-cash", "code"],
    ["tax-forecast.vat-annual", "code"],
    ["tax-forecast.vat-simplified", "code"],
    ["tax-forecast.vat-group", "code"],
  ]);
  assert.deepEqual(catalogEntry("irpf.low-value")?.value,
    "закон: 300,00 € за единицу, 25 000,00 € в год, налоговые периоды с 2015, приоритет 0 (общая норма LIS 12.3.e)");
  assert.deepEqual(catalogEntry("spain-tax.vat-rates")?.value, "21 % (régimen general) зашито в квоте 303; 10 % и 4 % в расчётах не зашиты — для сведения");
  assert.deepEqual(catalogEntry("reta.contributions")?.value,
    "в расчётах не зашито: квота RETA берётся из подписки «Соцстрах» или последнего списания — сторожить для сведения");
  assert.deepEqual(catalogEntry("aeat.deadlines")?.value,
    "130, 303, 349 за 2026: 20.04.2026, 20.07.2026, 20.10.2026, 01.02.2027; 390: 01.02.2027; 100 за 2026: 30.06.2027 (60 %) и 05.11.2027 (40 %)");
  assert.deepEqual(catalogEntry("irpf.scale.state-2026")?.value,
    "0 € — 9,5 %; 12 450 € — 12 %; 20 200 € — 15 %; 35 200 € — 18,5 %; 60 000 € — 22,5 %; 300 000 € — 24,5 %");
  assert.deepEqual(catalogEntry("irpf.personal-minimum-2026")?.value, "5 550,00 €");
  assert.deepEqual(catalogEntry("irpf.joint-reduction")?.value, "3 400,00 € в год");
  assert.deepEqual(catalogEntry("irpf.difficult-expenses")?.value, "5 %, не больше 2 000,00 € в год; IV квартал 2026 — 10 %, не больше 3 000,00 €");
  assert.deepEqual(catalogEntry("irpf.advance-130")?.value, "20 % чистого дохода; 2027 — 19 % при обороте 2025 ниже 250 000 €");
  assert.deepEqual(catalogEntry("spain-tax.invoice-regimes")?.value, "es_vat, eu_reverse, eu_charged, foreign_reverse, no_invoice");
  const direct = catalogEntry("tax-forecast.irpf-direct");
  assert.deepEqual([direct?.value, direct?.reviewedOn, direct?.sources.map(row => row.url)], ["версия ES-common-2026-12-01.2", "2026-12-01", [
    "https://www.boe.es/buscar/act.php?id=BOE-A-2007-6820", "https://www.boe.es/buscar/act.php?id=BOE-A-2006-20764",
    "https://www.boe.es/buscar/doc.php?id=BOE-A-2026-24701",
    "https://sede.agenciatributaria.gob.es/Sede/ayuda/calendario-contribuyente/calendario-contribuyente-2026/plazos-presentacion-autoliquidaciones-domiciliacion-bancaria.html",
  ]]);
  assert.equal(rulePathOf(["irpf.scale.state-2026", "irpf.low-value"]), "versioned");
  assert.equal(rulePathOf(["irpf.scale.state-2026"]), "code");
  assert.equal(rulePathOf([]), "code");
  assert.equal(rulePathOf(["reta.contributions"]), "info");
  assert.equal(rulePathOf(["reta.contributions", "aeat.deadlines"]), "code");
});

test("реестр показывает порог, который применяют расчёты: закон и действующая версия владельца", () => {
  const owner = { id: "v-600", scope: "period" as const, from: "2027-01-01", until: null, appliedFrom: null, unitLimitMinor: "60000",
    annualCapMinor: "2500000", source: "Радар: BOE-A-2026-90001", setBy: "owner" as const, priority: 1, priorityBasis: "lex posterior: BOE-A-2026-90001",
    sphere: { groups: null, condition: "new" as const } };
  const law = ruleCatalog().find(row => row.id === "irpf.low-value")!.value;
  assert.equal(ruleCatalog([...lawRules, owner]).find(row => row.id === "irpf.low-value")?.value, `${law}; версия владельца: 600,00 € за единицу, `
    + "25 000,00 € в год, налоговые периоды с 2027, приоритет 1 (lex posterior: BOE-A-2026-90001)");
});
