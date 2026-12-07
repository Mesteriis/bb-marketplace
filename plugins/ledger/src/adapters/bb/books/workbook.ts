// One book of a year in the AEAT format tipo of the joint IVA and IRPF books (LSI.xlsx, actualizado 01-01-2026; checked
// against its own notes): the file named «Ejercicio + NIF + type + name», the header of the template (rows 1–10), a line per
// invoice part and a line per collection repeating the invoice's data with its period of IVA (LSI.xlsx, rows 18 and 22 of the sheet's notes), decimals
// with a comma (LSI.xlsx, row 14 of the sheet's notes), dates dd/mm/yyyy (LSI.xlsx, row 16 of the sheet's notes), received invoices numbered in order by year, apart for entries
// without an invoice (LSI.xlsx, row 48 of the sheet's notes). What Ledger does not know is left empty and named in `gaps`. Reversals and differences
// are their own lines with their signs (LSI.xlsx, row 19 of the sheet's notes). The book of provisiones de fondos y suplidos has no AEAT format: Ledger's own.
import type { BookEntry, BookKind } from "../../../core/books/model.ts";
import { writeXlsx, type Cell } from "../export/xlsx.ts";
import { aeatHeaderRows } from "./aeat-template.ts";

export type Taxpayer = { taxId: string; name: string };
const day = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
/** Decimal(12,2) of the format: no thousands separator, a comma, the minus on the left. */
export function decimal(minor: string | bigint) {
  const value = BigInt(minor);
  const absolute = value < 0n ? -value : value;
  return `${value < 0n ? "-" : ""}${absolute / 100n},${(absolute % 100n).toString().padStart(2, "0")}`;
}
const percent = (rate: string) => `${rate},00`;
const columnIndex = (name: string) => [...name].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
function row(width: number, cells: Record<string, Cell | undefined>): Cell[] {
  const result: Cell[] = Array.from({ length: width }, () => null);
  for (const [column, value] of Object.entries(cells)) if (value !== undefined && value !== null && value !== "") result[columnIndex(column)] = value;
  return result;
}
const books = {
  issued: { type: "U", title: "LIBRO REGISTRO FACTURAS EXPEDIDAS Y LIBRO REGISTRO DE VENTAS E INGRESOS", column: "J", facts: "I", width: columnIndex("AJ") + 1,
    kind: "U (Unificado de Facturas Emitidas -IVA- y de Ventas e Ingresos -IRPF-)" },
  received: { type: "V", title: "LIBRO REGISTRO FACTURAS RECIBIDAS Y LIBRO REGISTRO DE COMPRAS Y GASTOS", column: "J", facts: "I", width: columnIndex("AP") + 1,
    kind: "V (Unificado de Facturas Recibidas -IVA- y de Compras y Gastos -IRPF-)" },
  assets: { type: "W", title: "LIBRO REGISTRO DE BIENES DE INVERSIÓN", column: "K", facts: "K", width: columnIndex("AN") + 1,
    kind: "W (Unificado de Bienes de Inversión del IVA y del IRPF)" },
} as const;

/** The counterparty's identification (LSI.xlsx, row 13 of the notes): a Spanish NIF as it is; an EU one as NIF-IVA (02); another — 06 with the country. */
function identity(entry: BookEntry) {
  const taxId = entry.counterparty?.taxId?.replace(/[\s./-]/gu, "") ?? null;
  if (!taxId) return {};
  const country = /^[A-Z]{2}/u.exec(taxId)?.[0] ?? null;
  if (entry.vat?.form349 || entry.vat?.treatment === "eu_b2b" || entry.vat?.treatment === "eu_services") return { type: "02", taxId };
  if (/^[0-9A-Z][0-9]{7}[0-9A-Z]$/u.test(taxId)) return { taxId };
  return { type: "06", country, taxId };
}

const gapsOf: Record<BookKind, string[]> = {
  issued: ["«Actividad» (код, тип, эпиграф IAE) не заполнена: в карточке дела этих данных нет.",
    "«Serie» не отделена от номера: номер счёта целиком в «Número».",
    "Поступление по счёту прошлого года стоит в книге года поступления (IRPF по кассе) с периодом IVA счёта: межгодовой случай шаблон LSI не описывает — вопрос бухгалтеру."],
  received: ["«Concepto de Gasto» (G01–G46) не заполнен: соответствие категорий расходов Ledger кодам AEAT не подтверждено.",
    "«Actividad» (код, тип, эпиграф IAE) не заполнена: в карточке дела этих данных нет.",
    "При доле делового использования испанский счёт показан деловой частью: «Base Imponible», «Cuota IVA Soportado» и «Total Factura» — как «Cuota Deducible» и «Gasto Deducible»; полные суммы такого счёта в запись книги не входят. При обратном начислении (услуги ЕС и третьих стран) база, IVA и итог — полные, деловая часть — только в «Cuota Deducible» и «Gasto Deducible»."],
  assets: ["«Tipo de Bien», «Método de Amortización», «Porcentaje», «Valor Adquisición» не заполнены: в записи книги их нет.",
    "«Actividad» (код, тип, эпиграф IAE) не заполнена: в карточке дела этих данных нет."],
  provisions: ["Своя форма Ledger: у AEAT нет формата книги провизий и суплидо; колонки — по ст. 6.3 Orden HAC/773/2019. Провизии (авансы на расходы клиента) Ledger не ведёт — только суплидо счетов.",
    "«Perceptor del suplido» (имя и NIF получателя) не заполнен: в счёте его нет — допишите по документу оплаты."],
};

export function booksWorkbook(year: number, book: BookKind, entries: readonly BookEntry[], payer: Taxpayer) {
  const own = entries.filter(entry => entry.book === book && entry.period.year === year)
    .sort((a, b) => a.operationOn.localeCompare(b.operationOn) || a.seq - b.seq);
  if (book === "provisions") {
    // HAC/773/2019 art. 6.3: the entry's number, the nature (provision or suplido), the date, the amount, who paid the
    // provision or received the suplido (name and NIF), the invoice that shows it.
    const rows: Cell[][] = [["LIBRO REGISTRO DE PROVISIONES DE FONDOS Y SUPLIDOS (формат Ledger, не AEAT)"], [`Ejercicio: ${year}`], [`NIF: ${payer.taxId}`],
      [`NOMBRE O RAZÓN SOCIAL: ${payer.name}`], [],
      ["Número de anotación", "Naturaleza", "Fecha", "Importe", "Cliente (por cuenta de quien)", "NIF Cliente", "Perceptor del suplido", "Número de factura", "Concepto", "Referencia Externa"],
      ...own.map(entry => [String(entry.seq), "Suplido", day(entry.operationOn), decimal(entry.amountMinor ?? "0"), entry.counterparty?.name ?? null,
        entry.counterparty?.taxId ?? null, null, entry.invoice ?? entry.number ?? null, entry.title, `${entry.document}#${entry.seq}`])];
    return { name: `${year}${payer.taxId} provisiones y suplidos ${payer.name}.xlsx`, contentBase64: writeXlsx([{ name: "PROVISIONES_SUPLIDOS", rows }]).toString("base64"),
      gaps: gapsOf.provisions };
  }
  const layout = books[book];
  const { width } = layout;
  const head: Cell[][] = [
    row(width, { [layout.column]: `${layout.title} (Nombre del fichero: ${year}${payer.taxId}${layout.type}${payer.name})` }),
    row(width, { [layout.facts]: `Ejercicio: ${year}` }), row(width, { [layout.facts]: `NIF: ${payer.taxId}` }),
    row(width, { [layout.facts]: `@ (Tipo de Libro Registro): ${layout.kind}` }), row(width, { [layout.facts]: `NOMBRE O RAZÓN SOCIAL: ${payer.name}` }),
    row(width, aeatHeaderRows[book][6]), row(width, {}), row(width, aeatHeaderRows[book][8]), row(width, aeatHeaderRows[book][9]), row(width, aeatHeaderRows[book][10])];
  const ref = (entry: BookEntry) => `${entry.document}#${entry.seq}`;
  let data: Cell[][] = [];
  if (book === "issued") {
    // The invoice's data the lines of its collections repeat.
    const invoices = new Map(entries.filter(entry => entry.book === "issued" && entry.vat).map(entry => [entry.invoice ?? entry.number ?? "", entry]));
    data = own.map(entry => {
      const source = entry.vat ? entry : invoices.get(entry.invoice ?? "") ?? entry;
      const id = identity(source);
      const correction = /:(rect:|void$)/u.test(source.document);
      // A collection repeats its invoice's data, its IVA period among them (LSI.xlsx, rows 18 and 22 of the sheet's notes).
      const common = { A: String(source.period.year), B: `${source.period.quarter}T`, F: correction ? "R1" : id.taxId ? "F1" : "F2",
        I: day(source.issuedOn ?? source.operationOn), J: source.issuedOn && source.issuedOn !== source.operationOn ? day(source.operationOn) : undefined,
        L: source.number ?? undefined, N: id.type, O: id.country ?? undefined, P: id.taxId, Q: source.counterparty?.name, R: "01" };
      const vat = entry.vat;
      if (vat) {
        const subject = vat.treatment === "domestic";
        return row(width, { ...common, S: subject ? "S1" : vat.treatment === "eu_b2b" || vat.treatment === "non_eu" ? "N2" : undefined,
          G: entry.irpf ? "I01" : undefined, H: entry.irpf ? decimal(entry.irpf.minor) : undefined,
          U: decimal(BigInt(vat.baseMinor) + BigInt(vat.quotaMinor)), V: decimal(vat.baseMinor), W: subject && vat.rate ? percent(vat.rate) : undefined,
          X: subject ? decimal(vat.quotaMinor) : undefined,
          AE: entry.irpf?.retentionRate ? percent(entry.irpf.retentionRate) : undefined, AF: entry.irpf?.withheldMinor ? decimal(entry.irpf.withheldMinor) : undefined, AJ: ref(entry) });
      }
      // A collection (RIRPF art. 7.2.1º): its own line with the invoice's data, the base it carries and the retention (LSI.xlsx, row 26 of the sheet's notes).
      return row(width, { ...common, G: entry.irpf ? "I01" : undefined, H: entry.irpf ? decimal(entry.irpf.minor) : undefined,
        AA: day(entry.operationOn), AB: entry.amountMinor ? decimal(entry.amountMinor) : undefined, AC: "01",
        AE: entry.irpf?.retentionRate ? percent(entry.irpf.retentionRate) : undefined, AF: entry.irpf?.withheldMinor ? decimal(entry.irpf.withheldMinor) : undefined, AJ: ref(entry) });
    });
  } else if (book === "received") {
    // Número Recepción: in order of reception within the year; entries without an invoice («SF») numbered apart (LSI.xlsx, row 48 of the sheet's notes).
    const numbers = new Map<number, number>();
    let invoiceNumber = 0;
    let plainNumber = 0;
    for (const entry of [...own].sort((a, b) => (a.issuedOn ?? a.operationOn).localeCompare(b.issuedOn ?? b.operationOn) || a.seq - b.seq)) {
      // A number (the notes' «SF-1» is the pair type – number), the SF entries counted apart.
      numbers.set(entry.seq, entry.vat ? ++invoiceNumber : ++plainNumber);
    }
    data = own.map(entry => {
      const id = identity(entry);
      const vat = entry.vat;
      const reverse = vat?.treatment === "eu_services" || vat?.treatment === "isp";
      const whole = vat && (vat.treatment === "es_vat" || reverse);
      return row(width, { A: String(entry.period.year), B: `${entry.period.quarter}T`, F: vat ? (id.taxId ? "F1" : "F2") : "SF",
        H: entry.irpf ? decimal(entry.irpf.minor) : undefined, I: day(entry.operationOn), K: entry.number ?? undefined,
        // Fecha Recepción always has content (LSI.xlsx, row 30 of the sheet's notes): the day received (`issuedOn` of a purchase
        // is its `receivedOn`), else the document's own day.
        M: day(entry.issuedOn ?? entry.operationOn), N: numbers.get(entry.seq), P: id.type, Q: id.country ?? undefined, R: id.taxId,
        S: entry.counterparty?.name ?? entry.title, T: vat ? "01" : undefined, U: vat ? "N" : undefined, V: vat ? (reverse ? "S" : "N") : undefined, W: vat ? "N" : undefined,
        AA: vat ? decimal(vat.baseMinor) : undefined, AB: whole && vat.rate ? percent(vat.rate) : undefined,
        // Cuota IVA Soportado: the supplier's IVA of the business part (deducted whole); a reverse charge — the self-assessed
        // quota. Total Factura: what the supplier charged for that part — base and its IVA (a reverse charge — the base).
        AC: vat && vat.treatment === "es_vat" ? decimal(vat.deductibleMinor) : vat && reverse ? decimal(vat.quotaMinor) : undefined,
        Z: vat ? decimal(BigInt(vat.baseMinor) + (vat.treatment === "es_vat" ? BigInt(vat.deductibleMinor) : 0n)) : undefined,
        AD: vat ? decimal(vat.deductibleMinor) : undefined, AP: ref(entry) });
    });
  } else {
    // Accumulated depreciation of each asset at the start and the end of each recorded quarter.
    const before = new Map<string, bigint>();
    for (const entry of entries.filter(item => item.book === "assets" && (item.period.year < year)).sort((a, b) => a.seq - b.seq)) {
      const asset = entry.document.split(":")[1];
      before.set(asset, (before.get(asset) ?? 0n) + BigInt(entry.irpf?.minor ?? "0"));
    }
    data = own.map(entry => {
      const asset = entry.document.split(":")[1];
      const start = before.get(asset) ?? 0n;
      const quota = BigInt(entry.irpf?.minor ?? "0");
      before.set(asset, start + quota);
      return row(width, { A: String(entry.period.year), B: `${entry.period.quarter}T`, G: asset, H: entry.title, I: day(entry.operationOn),
        N: decimal(start), O: decimal(quota), P: decimal(start + quota), AN: ref(entry) });
    });
  }
  const sheet = book === "issued" ? "EXPEDIDAS_INGRESOS" : book === "received" ? "RECIBIDAS_GASTOS" : "BIENES-INVERSIÓN";
  return { name: `${year}${payer.taxId}${layout.type}${payer.name}.xlsx`, contentBase64: writeXlsx([{ name: sheet, rows: [...head, ...data] }]).toString("base64"),
    gaps: gapsOf[book] };
}
