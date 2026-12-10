import assert from "node:assert/strict";
import { test } from "node:test";
import { vatQuarter } from "../../src/core/spain-tax/quarter.ts";
import { boxValue, monthQuarter, parseEuro, quarterMonth, resultText, sectionsOf } from "../../src/ui/spain-tax/model.ts";

const nb = " ";
const view = vatQuarter({ year: 2026, quarter: 4, sales: [], expenses: [], debits: [], decisions: new Map(), invoices: new Map(),
  filed: [{ year: 2026, quarter: 3, resultMinor: "-1411", pendingMinor: "0" }] });

test("303 по разделам бланка: начислено, к вычету, результат, дополнительная информация", () => {
  assert.deepEqual(sectionsOf(view).map(section => [section.title, section.rows.map(row => row.box)]), [
    ["IVA devengado", ["07", "08", "09", "10", "11", "12", "13", "27"]],
    ["IVA deducible", ["28", "29", "36", "37", "45"]],
    ["Resultado", ["46", "64", "65", "66", "110", "78", "87", "69", "71"]],
    ["Información adicional", ["59", "120"]],
  ]);
  assert.deepEqual(["08", "110"].map(code => boxValue(view.boxes.find(row => row.box === code)!)), ["21 %", `14,11${nb}€`]);
});

// Old tails of the tax audit: the boxes shown only when used — 14/15 (a modification, art. 80 LIVA), 30/31 and 38/39 (capital
// goods, art. 108 LIVA) — are on the screen in the form's order when the quarter has them.
test("303: поля 14/15, 30/31 и 38/39, когда они есть, видны в своих разделах по порядку бланка", () => {
  const extra = ["14", "15", "30", "31", "38", "39"].map(box => ({ box, label: box, minor: "100", text: null }));
  const sections = sectionsOf({ ...view, boxes: [...view.boxes, ...extra] });
  assert.deepEqual(sections.slice(0, 2).map(section => [section.title, section.rows.map(row => row.box)]), [
    ["IVA devengado", ["07", "08", "09", "10", "11", "12", "13", "14", "15", "27"]],
    ["IVA deducible", ["28", "29", "30", "31", "36", "37", "38", "39", "45"]],
  ]);
});

test("результат 71: к уплате, a compensar, ноль; квартал по месяцу и обратно", () => {
  assert.deepEqual(resultText({ ...view, resultMinor: "689" }), { value: `6,89${nb}€`, note: "к уплате", tone: "warning" });
  assert.deepEqual(resultText({ ...view, resultMinor: "-1411" }), { value: `−14,11${nb}€`, note: "a compensar", tone: "success" });
  assert.deepEqual(resultText({ ...view, resultMinor: "0" }), { value: `0,00${nb}€`, note: "к уплате нет", tone: undefined });
  assert.equal(quarterMonth(2026, 4), "2026-10");
  assert.deepEqual(monthQuarter("2026-11"), { year: 2026, quarter: 4 });
});

test("сумма владельца в центы: −14,11, 2 817,85, 0; не сумма — null", () => {
  assert.deepEqual(["−14,11", "-14.11 €", "2 817,85", "2.817,85", "0", "12", "abc", "1,234"].map(parseEuro),
    ["-1411", "-1411", "281785", "281785", "0", "1200", null, null]);
});
