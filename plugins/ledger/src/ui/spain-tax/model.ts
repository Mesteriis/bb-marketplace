// Words of «Налоги Испании»: how a row counts, where its regime comes from, the 303 boxes by section.
import type { VatBasis, VatBox, VatQuarterView, VatTreatment } from "../../core/spain-tax/contract.ts";
import type { InvoiceRegime } from "../../core/spain-tax/invoices.ts";
import type { SupplierPlace } from "../../core/spain-tax/suppliers.ts";
import { amount } from "../kit/money.ts";

export const treatmentLabels: Record<VatTreatment, string> = {
  domestic: "Испания, IVA 21 %", eu_b2b: "ЕС B2B, без IVA (349 S)", non_eu: "Третья страна, no sujeta", unknown_client: "Клиент без режима IVA",
  eu_services: "Поставщик ЕС, самоначисление (349 I)", isp: "Не установлен в Испании, inversión del sujeto pasivo", es_vat: "IVA в счёте, к вычету",
  eu_charged: "IVA начислен поставщиком ЕС, не вычитается", no_invoice: "Нет фактуры с IVA", missing_vat: "Нет суммы IVA в расходе",
  unclassified: "Не классифицирован", foreign_currency: "Не в EUR",
};

export const basisLabels: Record<VatBasis, string> = {
  invoice: "по счёту", invoice_hint: "подсказка — проверьте", supplier: "по поставщику, без счёта", none: "счёт клиенту",
};

export const regimeLabels: Record<InvoiceRegime, string> = {
  es_vat: "1 · Испанский IVA в счёте", eu_reverse: "2 · ЕС, inversión del sujeto pasivo 0 %",
  eu_charged: "3 · ЕС начислил IVA без NIF-IVA", foreign_reverse: "4 · Не установлен в Испании, inversión del sujeto pasivo 0 %",
  no_invoice: "5 · Без выделенного IVA / без счёта",
};

export const placeLabels: Record<SupplierPlace, string> = { es: "Испания", eu: "ЕС", non_eu: "Третья страна", unknown: "Не знаю" };

/** The form's sections, in its order; boxes outside the list are not shown. */
export const boxSections: readonly { id: string; title: string; boxes: readonly string[] }[] = [
  { id: "accrued", title: "IVA devengado", boxes: ["07", "08", "09", "10", "11", "12", "13", "27"] },
  { id: "deductible", title: "IVA deducible", boxes: ["28", "29", "36", "37", "45"] },
  { id: "result", title: "Resultado", boxes: ["46", "64", "65", "66", "110", "78", "87", "69", "71"] },
  { id: "info", title: "Información adicional", boxes: ["59", "120"] },
];

export function boxValue(box: VatBox) {
  if (box.text !== null) return `${box.text} %`;
  return box.minor === null ? "не считается" : amount(box.minor, "EUR");
}

export function sectionsOf(view: VatQuarterView) {
  const byCode = new Map(view.boxes.map(row => [row.box, row]));
  return boxSections.map(section => ({ ...section, rows: section.boxes.flatMap(code => byCode.get(code) ?? []) }));
}

/** «К уплате», «a compensar» or «0» for casilla 71. */
export function resultText(view: VatQuarterView) {
  if (view.resultMinor === null) return { value: "не считается", note: "правила года не заведены", tone: "warning" as const };
  const minor = BigInt(view.resultMinor);
  if (minor > 0n) return { value: amount(view.resultMinor, "EUR"), note: "к уплате", tone: "warning" as const };
  if (minor < 0n) return { value: amount(view.resultMinor, "EUR"), note: "a compensar", tone: "success" as const };
  return { value: amount("0", "EUR"), note: "к уплате нет", tone: undefined };
}

export const quarterMonth = (year: number, quarter: number) => `${year}-${String((quarter - 1) * 3 + 1).padStart(2, "0")}`;
export const monthQuarter = (month: string) => ({ year: Number(month.slice(0, 4)), quarter: Math.ceil(Number(month.slice(5, 7)) / 3) });

/** «1 234,56» or «-14,11» typed by the owner → cents; `null` when it is not a sum. */
export function parseEuro(text: string): string | null {
  const match = /^\s*([-−]?)\s*(\d{1,3}(?:[\s .]\d{3})*|\d+)(?:[,.](\d{1,2}))?\s*€?\s*$/u.exec(text);
  if (!match) return null;
  const cents = BigInt(match[2].replace(/[\s .]/gu, "")) * 100n + BigInt((match[3] ?? "0").padEnd(2, "0"));
  return cents === 0n ? "0" : `${match[1] ? "-" : ""}${cents}`;
}
