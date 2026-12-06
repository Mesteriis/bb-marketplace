// The year's books in the AEAT format tipo (LSI.xlsx, «Diseños de registro normalizados», actualizado 01-01-2026): the
// three sheets of joint keeping of IVA and IRPF (types U, V, W), the columns where LSI.xlsx puts them. Ledger fills the
// fields it knows; the rest stay empty. A reversal is a row with the opposite sign («por sustitución», note 19).
import type { BookEntry } from "../../../core/books/model.ts";
import { writeXlsx, type Cell } from "../export/xlsx.ts";

type Taxpayer = { taxId: string | null; name: string };
const day = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const money = (minor: string | undefined) => minor === undefined ? null : Number(minor) / 100;
const columnIndex = (name: string) => [...name].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
function row(width: number, cells: Record<string, Cell | undefined>): Cell[] {
  const result: Cell[] = Array.from({ length: width }, () => null);
  for (const [column, value] of Object.entries(cells)) if (value !== undefined) result[columnIndex(column)] = value;
  return result;
}
const head = (width: number, column: string, title: string, year: number, type: string, payer: Taxpayer) => [
  row(width, { [column]: title }), row(width, { [column]: `Ejercicio: ${year}` }), row(width, { [column]: `NIF: ${payer.taxId ?? ""}` }),
  row(width, { [column]: `@ (Tipo de Libro Registro): ${type}` }), row(width, { [column]: `NOMBRE O RAZÓN SOCIAL: ${payer.name}` })];
/** Intra-EU operations (349); `isp` — the purchase whose IVA the buyer accounts for (inversión del sujeto pasivo). */
const intraEu = new Set(["eu_b2b", "eu_services"]);
const reverseCharge = new Set(["isp", "eu_services"]);
/** The counterparty's identification: NIF for Spain, NIF-IVA (02) for the EU, other (06) outside. */
function identity(entry: BookEntry) {
  const taxId = entry.counterparty?.taxId ?? null;
  if (!taxId) return {};
  const country = entry.vat?.form349?.country ?? (/^[A-Z]{2}/u.exec(taxId)?.[0] ?? null);
  if (entry.vat && intraEu.has(entry.vat.treatment)) return { type: "02", country, taxId };
  return { type: null, country: null, taxId };
}

export function booksWorkbook(year: number, entries: readonly BookEntry[], payer: Taxpayer) {
  const own = entries.filter(entry => entry.period.year === year).sort((a, b) => a.seq - b.seq);
  const common = (entry: BookEntry) => ({ A: entry.period.year, B: `${entry.period.quarter}T` });
  const issuedWidth = columnIndex("AJ") + 1;
  const issued = [...head(issuedWidth, "J", "LIBRO REGISTRO FACTURAS EXPEDIDAS Y LIBRO REGISTRO DE VENTAS E INGRESOS", year,
    "U (Unificado de Facturas Emitidas -IVA- y de Ventas e Ingresos -IRPF-)", payer),
  row(issuedWidth, { A: "Autoliquidación", C: "Actividad", F: "Tipo de Factura", G: "Concepto de Ingreso", H: "Ingreso Computable", I: "Fecha Expedición",
    J: "Fecha Operación", K: "Identificación de la Factura", N: "NIF Destinatario", Q: "Nombre Destinatario", R: "Clave de Operación",
    S: "Calificación de la Operación", T: "Operación Exenta", U: "Total Factura", V: "Base Imponible", W: "Tipo de IVA", X: "Cuota IVA Repercutida",
    AE: "Tipo Retención del IRPF", AF: "Importe Retenido del IRPF", AJ: "Referencia Externa" }),
  row(issuedWidth, { A: "Ejercicio", B: "Periodo", K: "Serie", L: "Número", N: "Tipo", O: "Código País", P: "Identificación" }),
  ...own.filter(entry => entry.book === "issued").map(entry => {
    const id = identity(entry);
    const vat = entry.vat;
    return row(issuedWidth, { ...common(entry), H: entry.irpf ? money(entry.irpf.minor) : undefined, I: day(entry.operationOn), L: entry.number ?? undefined,
      N: id.type ?? undefined, O: id.country ?? undefined, P: id.taxId, Q: entry.counterparty?.name,
      U: vat ? money((BigInt(vat.baseMinor) + BigInt(vat.quotaMinor)).toString()) : undefined, V: vat ? money(vat.baseMinor) : undefined,
      W: vat?.rate ? Number(vat.rate) : undefined, X: vat ? money(vat.quotaMinor) : undefined,
      AF: entry.irpf?.withheldMinor ? money(entry.irpf.withheldMinor) : undefined, AJ: `${entry.document}#${entry.seq}` });
  })];
  const receivedWidth = columnIndex("AP") + 1;
  const received = [...head(receivedWidth, "J", "LIBRO REGISTRO FACTURAS RECIBIDAS Y LIBRO REGISTRO DE COMPRAS Y GASTOS", year,
    "V (Unificado de Facturas Recibidas -IVA- y de Compras y Gastos -IRPF-)", payer),
  row(receivedWidth, { A: "Autoliquidación", C: "Actividad", F: "Tipo de Factura", G: "Concepto de Gasto", H: "Gasto Deducible", I: "Fecha Expedición",
    J: "Fecha Operación", K: "Identificación Factura del Expedidor", M: "Fecha Recepción", N: "Número Recepción", P: "NIF Expedidor", S: "Nombre Expedidor",
    T: "Clave de Operación", V: "Inversión del Sujeto Pasivo", AA: "Base Imponible", AB: "Tipo de IVA", AC: "Cuota IVA Soportado", AD: "Cuota Deducible",
    AP: "Referencia Externa" }),
  row(receivedWidth, { A: "Ejercicio", B: "Periodo", K: "(Serie-Número)", P: "Tipo", Q: "Código País", R: "Identificación" }),
  ...own.filter(entry => entry.book === "received").map(entry => {
    const id = identity(entry);
    const vat = entry.vat;
    return row(receivedWidth, { ...common(entry), H: entry.irpf ? money(entry.irpf.minor) : undefined, I: day(entry.operationOn), K: entry.number ?? undefined,
      N: String(entry.seq), P: id.type ?? undefined, Q: id.country ?? undefined, R: id.taxId, S: entry.counterparty?.name,
      V: vat ? (reverseCharge.has(vat.treatment) ? "S" : "N") : undefined, AA: vat ? money(vat.baseMinor) : undefined, AB: vat?.rate ? Number(vat.rate) : undefined,
      AC: vat && reverseCharge.has(vat.treatment) ? money(vat.quotaMinor) : undefined, AD: vat ? money(vat.deductibleMinor) : undefined, AP: `${entry.document}#${entry.seq}` });
  })];
  const assetsWidth = columnIndex("AN") + 1;
  const assets = [...head(assetsWidth, "K", "LIBRO REGISTRO DE BIENES DE INVERSIÓN", year, "W (Unificado de Bienes de Inversión del IVA y del IRPF)", payer),
  row(assetsWidth, { A: "Autoliquidación", C: "Actividad", F: "Tipo de Bien", G: "Descripción del Bien", I: "Fecha Inicio Utilización", J: "Valor Adquisición",
    K: "Valor Amortizable", L: "Método de Amortización", M: "Porcentaje de Amortización", N: "Amortización", AN: "Referencia Externa" }),
  row(assetsWidth, { A: "Ejercicio", B: "Periodo", G: "Identificador", H: "Literal", N: "Acumulada al Inicio", O: "Cuota Resultante", P: "Acumulada al final", Q: "Pendiente" }),
  ...own.filter(entry => entry.book === "assets").map(entry => row(assetsWidth, { ...common(entry), G: entry.document.split(":")[1], H: entry.title,
    O: entry.irpf ? money(entry.irpf.minor) : undefined, AN: `${entry.document}#${entry.seq}` }))];
  const bytes = writeXlsx([{ name: "EXPEDIDAS_INGRESOS", rows: issued }, { name: "RECIBIDAS_GASTOS", rows: received }, { name: "BIENES-INVERSIÓN", rows: assets }]);
  return { name: `${year}${payer.taxId ?? ""} libros registro.xlsx`, contentBase64: bytes.toString("base64") };
}
