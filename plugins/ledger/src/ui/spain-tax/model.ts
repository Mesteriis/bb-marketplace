// Words of «Налоги Испании»: how a row counts, where its regime comes from, the 303 boxes by section.
import type { VatBasis, VatBox, VatQuarterView, VatTreatment } from "../../core/spain-tax/contract.ts";
import type { InvoiceRegime } from "../../core/spain-tax/invoices.ts";
import type { SupplierPlace } from "../../core/spain-tax/suppliers.ts";
import { euro } from "../../core/spain-tax/text.ts";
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
  // 14/15, 30/31 and 38/39 come only when the quarter has them (the view leaves them out otherwise).
  { id: "accrued", title: "IVA devengado", boxes: ["07", "08", "09", "10", "11", "12", "13", "14", "15", "27"] },
  { id: "deductible", title: "IVA deducible", boxes: ["28", "29", "30", "31", "36", "37", "38", "39", "45"] },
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

type Outcome = "" | "pay" | "compensate" | "refund" | "zero";
/** The kinds of a filed 303's result: a refund only for the year's last period (art. 115.Uno LIVA, balance at 31 December). */
export function outcomeOptions(quarter: number): { value: Outcome; label: string }[] {
  return [{ value: "", label: "Не задано — ждёт бухгалтера" }, { value: "pay", label: "К уплате" }, { value: "compensate", label: "A compensar" },
    ...quarter === 4 ? [{ value: "refund" as const, label: "Возврат запрошен" }] : [], { value: "zero", label: "Ноль" }];
}

/** The kind of result against its sign: a mismatch is said, never corrected. */
export function outcomeWarning(outcome: Outcome, resultMinor: string | null): string | null {
  if (!outcome || resultMinor === null) return null;
  const sign = BigInt(resultMinor);
  const text = euro(resultMinor);
  if (outcome === "pay" && sign <= 0n) return `«К уплате» при результате ${text}: к уплате бывает только положительный результат — проверьте поданную форму.`;
  if (outcome === "compensate" && sign >= 0n) return `«A compensar» при результате ${text}: переносится только отрицательный результат — проверьте поданную форму.`;
  if (outcome === "refund" && sign >= 0n) return `«Возврат запрошен» при результате ${text}: возврат бывает только при отрицательном результате — проверьте поданную форму.`;
  if (outcome === "zero" && sign !== 0n) return `«Ноль» при результате ${text}: проверьте поданную форму.`;
  return null;
}

/**
 * The field of a filed declaration's result. 130: casilla 19 — in a complementaria the form's 19 is 17 − 18 (18 — the earlier
 * results, AEAT instructions of model 130): what it adds, so the quarter's sum is right (review of move 1 of the K3 tails, 3).
 */
export function filedResultField(model: string) {
  return model === "303" ? { label: "Результат, casilla 71", hint: "Минус — a compensar или к возврату" }
    : model === "130" ? { label: "Результат, casilla 19", hint: "Минус — negativa. В complementaria — её casilla 19 (17 − 18: за вычетом прежних результатов), а не casilla 17." }
    : { label: "Результат декларации", hint: "Минус — a compensar или к возврату" };
}
