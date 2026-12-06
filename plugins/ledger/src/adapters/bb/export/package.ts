import { sha256 } from "../mactower-snapshot.ts";
import { exportOriginal, quarterWindow, type ExportOriginal, type IssuedInvoice, type QuarterRequest } from "../../../core/export/model.ts";
import type { quarterSnapshot } from "./sources.ts";
import { writeXlsx, type Cell } from "./xlsx.ts";
import { maxPackageBytes, writeZip, type ZipEntry } from "./zip.ts";

const extension = new Map([
  ["application/pdf", "pdf"], ["image/png", "png"], ["image/jpeg", "jpg"], ["image/webp", "webp"],
  ["application/xml", "xml"], ["text/xml", "xml"], ["text/plain", "txt"],
]);

type Kind = "income" | "expense" | "tax";
type Document = { kind: Kind; recordId: string; id: string; name: string; mediaType: string; sha256: string; bytes: number; path: string };

const taxFields = ["Valor fiscal (céntimos EUR)", "Tipo fiscal", "Fecha del tipo fiscal", "Fuente fiscal", "Criterio fiscal"];
const contractFields = ["Tipo contractual", "Fecha del tipo contractual", "Fuente contractual", "Criterio contractual"];

function exchangeCells(value: IssuedInvoice["contractRate"]): Cell[] {
  return [value?.rate ?? null, value?.date ?? null, value?.source ?? null, value?.basis ?? null];
}

function integer(minor: string): Cell {
  // Excel displays at most 15 significant decimal digits; retain longer integers verbatim.
  return minor.replace(/^-/, "").length <= 15 ? Number(minor) : minor;
}

function nullableInteger(minor: string | null): Cell {
  return minor === null ? null : integer(minor);
}

function taxCells(value: IssuedInvoice["tax"]): Cell[] {
  return [value ? integer(value.eurMinor) : null, ...exchangeCells(value)];
}

export function buildQuarterPackage(request: QuarterRequest, data: ReturnType<typeof quarterSnapshot>, version: number, issuedAt: string) {
  const documents: Document[] = [];
  const files: ZipEntry[] = [];
  const questions: Cell[][] = request.questions.map(question => [null, question]);
  const uniquePaths = new Set<string>();
  let totalBytes = 0;

  function addDocuments(kind: Kind, recordId: string, source: readonly ExportOriginal[]): Cell {
    let first: Cell = null;
    const ids = new Set<string>();
    for (const input of source) {
      const file = exportOriginal.parse(input);
      if (ids.has(file.id) || !file.bytes.length || sha256(file.bytes) !== file.sha256) {
        throw new Error("Оригинал отсутствует, повторяется или не прошёл проверку целостности.");
      }
      ids.add(file.id);
      const path = `originales/${kind}-${sha256(JSON.stringify([kind, recordId, file.id, file.sha256]))}.${extension.get(file.mediaType.toLowerCase()) ?? "bin"}`;
      if (uniquePaths.has(path)) throw new Error("Оригинал уже включён в пакет.");
      uniquePaths.add(path);
      totalBytes += file.bytes.length;
      if (totalBytes > maxPackageBytes) throw new Error("Пакет превышает допустимый размер архива.");
      files.push({ path, bytes: file.bytes });
      documents.push({ kind, recordId, id: file.id, name: file.name, mediaType: file.mediaType,
        sha256: file.sha256, bytes: file.bytes.length, path });
      first ??= { link: path };
    }
    return first;
  }

  const incomeRow = (row: IssuedInvoice) => {
    const original = addDocuments("income", row.id, row.originals);
    if (!original) questions.push([row.id, "Falta el original de la factura emitida."]);
    if (!row.tax) questions.push([row.id, "Confirmar la valoración fiscal de la factura."]);
    if (row.note) questions.push([row.id, row.note]);
    return [row.id, row.number, row.client, row.documentOn, row.operationOn, row.currency, integer(row.minor),
      nullableInteger(row.taxableBaseMinor), nullableInteger(row.vatMinor), ...taxCells(row.tax), ...exchangeCells(row.contractRate), original];
  };
  // A document of an earlier filed period's rectificativa (review 6 of the K1 audit) is no line of this quarter's income.
  const income = data.invoices.filter(row => !row.amends).map(incomeRow);
  const amended = data.invoices.filter(row => row.amends).map(row => [`${row.amends!.quarter}T ${row.amends!.year}`, ...incomeRow(row)]);

  const valuations = new Map((request.expenseTax ?? []).map(row => [row.expenseId, row.value]));
  const expenseRows: Cell[][] = [];
  const equipment: Cell[][] = [];
  for (const row of data.expenses) {
    const original = addDocuments("expense", row.id, data.originals.get(row.id) ?? []);
    const valuation = valuations.get(row.id) ?? null;
    valuations.delete(row.id);
    if (!original) questions.push([row.id, "Falta el justificante original del gasto."]);
    if (!valuation) questions.push([row.id, "Confirmar la valoración fiscal del gasto."]);
    if (row.category === "equipment") questions.push([row.id, "Confirmar fecha de puesta en servicio, afectación y amortización."]);
    const register = row.category === "equipment" ? equipment : expenseRows;
    register.push([row.id, row.supplier, row.category, row.date, row.currency, integer(row.minor), row.basis, ...taxCells(valuation), original]);
  }
  if (valuations.size) throw new Error("Налоговая оценка относится к расходу вне квартала или проекта.");

  const tax = data.tax.map(({ payment, declaration, period, document, original }) => [
    payment.id, period.year, period.code, declaration.model, declaration.formVersion, document.issuedOn,
    payment.paidOn, "EUR", integer(payment.minor), payment.reference, addDocuments("tax", payment.id, [original]),
  ]);
  const confirmed = data.confirmed.map(row => [
    String(row.account), String(row.id), String(row.date), String(row.currency), integer(String(row.net_minor)),
    integer(String(row.fee_minor)), integer((BigInt(String(row.net_minor)) + BigInt(String(row.fee_minor))).toString()),
    String(row.archive), Number(row.year), typeof row.number === "number" ? row.number : String(row.number), String(row.description),
  ]);
  const unmatched = data.unmatched.map(row => [row.account, row.id, row.date, row.currency, integer(row.minor), row.description]);
  if (unmatched.length) questions.push([null, "Revisar los movimientos bancarios de la hoja Sin conciliar."]);
  const classified = data.classified.map(row => [
    row.account, row.id, row.date, row.currency, integer(row.minor), row.description, row.reason,
  ]);

  const expenseHeaders = ["ID", "Proveedor", "Categoría", "Fecha de operación", "Moneda", "Importe (unidad menor)",
    "Concepto", ...taxFields, "Original"];
  const xlsx = writeXlsx([
    { name: "Ingresos", rows: [["ID versión", "N.º factura", "Cliente", "Fecha factura", "Fecha de operación", "Moneda",
      "Importe (unidad menor)", "Base imponible (unidad menor)", "IVA (céntimos EUR)", ...taxFields, ...contractFields, "Original"], ...income] },
    { name: "Gastos", rows: [expenseHeaders, ...expenseRows] },
    { name: "Bienes de inversión", rows: [expenseHeaders, ...equipment] },
    { name: "Pagos AEAT", rows: [["ID", "Ejercicio fiscal", "Período fiscal", "Modelo", "Versión del modelo", "Fecha justificante",
      "Fecha de pago", "Moneda", "Importe (céntimos EUR)", "Referencia", "Justificante"], ...tax] },
    { name: "Conciliación", rows: [["Cuenta", "Movimiento", "Fecha de pago", "Moneda", "Neto (unidad menor)",
      "Comisión (unidad menor)", "Aplicado (unidad menor)", "Archivo", "Año factura", "N.º factura", "Concepto"], ...confirmed] },
    { name: "Sin conciliar", rows: [["Cuenta", "Movimiento", "Fecha de pago", "Moneda",
      "Importe (unidad menor)", "Concepto"], ...unmatched] },
    { name: "Preguntas", rows: [["ID de origen", "Pregunta"], ...questions] },
    { name: "Originales", rows: [["Registro", "ID de origen", "ID original", "Nombre original", "SHA-256", "Bytes", "Ruta"],
      ...documents.map(doc => [doc.kind, doc.recordId, doc.id, doc.name, doc.sha256, doc.bytes, { link: doc.path }])] },
    { name: "Ingresos sin factura", rows: [["Cuenta", "Movimiento", "Fecha de abono", "Moneda",
      "Importe (unidad menor)", "Concepto", "Motivo"], ...classified] },
    ...amended.length ? [{ name: "Rectificativas", rows: [["Período rectificado", "ID versión", "N.º factura", "Cliente", "Fecha factura", "Fecha de operación",
      "Moneda", "Importe (unidad menor)", "Base imponible (unidad menor)", "IVA (céntimos EUR)", ...taxFields, ...contractFields, "Original"], ...amended] }] : [],
  ]);
  const manifest = {
    schemaVersion: 1, id: request.id, version, issuedAt,
    projectId: request.projectId, taxpayerId: request.taxpayerId, year: request.year, quarter: request.quarter,
    ...quarterWindow(request), accounts: request.accounts,
    workbook: { path: "gestoria.xlsx", sha256: sha256(xlsx), bytes: xlsx.length }, documents,
  };
  const zip = writeZip([{ path: "gestoria.xlsx", bytes: xlsx },
    { path: "manifest.json", bytes: Buffer.from(JSON.stringify(manifest, null, 2)) }, ...files]);
  return { xlsx, zip };
}
