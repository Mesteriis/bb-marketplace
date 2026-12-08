// The printed invoice, form 2 (the owner's choice of 08.12.2026, the mockup «v2»): a dark band at the top; the issuer on
// the left and «INVOICE / FACTURA» with the number on the right; a grey plate with the total, the due date, the method
// and the payment reference; the recipient and the dates; the lines; the tax mentions beside the totals; the bank details
// in a frame; the note and the place for a signature; the issuer and the page at each foot. Grey only.
// The form is built from the same document the earlier form prints (print-document.ts): every requisite of RD 1619/2012
// art. 6 and every tax mention is the same text, only placed otherwise. An optional QR block (VERI*FACTU) is placed at the
// top centre of the head; nothing builds it yet (a later slice).
import { type DocumentLanguage, type PrintDocument, type TableColumn, type TableRow } from "./print-document.ts";

/** A QR code's modules (true — dark), as the generator gives them; `verifiable` — the invoice is sent to the AEAT. */
export type QrBlock = { modules: readonly (readonly boolean[])[]; verifiable: boolean };
export type FormParty = { title: string; name: string; lines: string[] };
export type InvoiceForm = {
  language: DocumentLanguage;
  issuer: FormParty; recipient: FormParty;
  title: string; number: string; numberLabel: string;
  qr?: QrBlock;
  plate: { label: string; total: string; cells: { label: string; value: string }[] };
  datesTitle: string; dates: { label: string; value: string }[];
  table: { columns: TableColumn[]; rows: TableRow[]; notes: string[] };
  totals: { label: string; value: string; strong?: boolean }[];
  bank: { title: string; cells: { label: string; value: string; large?: boolean }[] } | null;
  note: { title: string; lines: string[] } | null;
  signature: { title: string; name: string };
  footer: { left: string; right: string };
};

const said = (language: DocumentLanguage, es: string, en: string) => language === "es" ? es : en;
const required = (language: DocumentLanguage, es: string, en: string) => language === "es" ? es : `${en} / ${es}`;

/** What form 2 prints beyond the earlier form's document: the bank's name, the signer fixed at issue. */
export type FormExtra = { bank?: string; signer?: string };

const monthNames = {
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  es: ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"],
} as const;
/** A period «2026-11» in words of the document's language (small slice 9, item 2); any other text as it is. */
export function periodText(value: string, language: DocumentLanguage) {
  const found = /^(\d{4})-(\d{2})$/u.exec(value);
  const month = found ? monthNames[language === "es" ? "es" : "en"][Number(found[2]) - 1] : undefined;
  if (!found || !month) return value;
  return language === "es" ? `${month} de ${found[1]}` : `${month} ${found[1]}`;
}

/** An IBAN in groups of four. */
export const ibanGroups = (value: string) => value.replace(/\s+/gu, "").toUpperCase().replace(/(.{4})(?=.)/gu, "$1 ");

/**
 * Form 2 of an invoice or a rectifying invoice from its document (the earlier form's blocks): the same texts, placed as
 * the mockup does. `currency` — the invoice's, for the payment currency; `qr` — the VERI*FACTU block when there is one.
 */
export function invoiceForm(document: PrintDocument, currency: string, qr?: QrBlock, extra: FormExtra = {}): InvoiceForm {
  const { language } = document;
  const block = <K extends PrintDocument["blocks"][number]["kind"]>(kind: K) =>
    document.blocks.filter((item): item is Extract<PrintDocument["blocks"][number], { kind: K }> => item.kind === kind);
  const title = block("title")[0]!.text;
  const [numberRow, ...dates] = block("facts")[0]!.rows;
  const [issuer, recipient] = block("parties")[0]!.parties;
  const table = block("table")[0]!;
  const totals = block("totals")[0]!.rows;
  const sections = block("section");
  const payment = sections.find(section => section.title === said(language, "Pago", "Payment"));
  const note = sections.find(section => section.title === said(language, "Nota", "Note"));
  const row = (label: string) => payment?.rows.find(item => item.label === label)?.value;
  const strong = [...totals].reverse().find(item => item.strong) ?? totals.at(-1)!;
  const due = row(said(language, "Vencimiento", "Due date"));
  const method = row(said(language, "Forma de pago", "Payment method"));
  const reference = row(said(language, "Concepto de la transferencia", "Payment reference"));
  const iban = row("IBAN");
  const bic = row("BIC");
  const party = (value: { title: string; lines: string[] }): FormParty => ({ title: value.title, name: value.lines[0] ?? "", lines: value.lines.slice(1) });
  const issuerParty = party(issuer!);
  const taxLine = issuerParty.lines.find(line => line.startsWith("NIF/VAT: "));
  return {
    language, issuer: issuerParty, recipient: party(recipient!), title, number: numberRow!.value, numberLabel: numberRow!.label,
    ...qr ? { qr } : {},
    plate: { label: strong.label, total: strong.value, cells: [
      ...due ? [{ label: said(language, "Vencimiento", "Due date"), value: due }] : [],
      ...method ? [{ label: said(language, "Forma de pago", "Method"), value: method.charAt(0).toLocaleUpperCase(language) + method.slice(1) }] : [],
      ...reference ? [{ label: said(language, "Referencia de pago", "Reference"), value: reference }] : [],
    ] },
    datesTitle: required(language, "Fechas", "Dates"),
    dates: dates.map(row => row.label === said(language, "Periodo", "Period") ? { ...row, value: periodText(row.value, language) } : row),
    // The description takes about 40 % of the table, as the mockup (the earlier form gives it 36 %); the quantity, with
    // its unit, 9 %.
    table: { columns: table.columns.length === 6 ? table.columns.map((column, index) => ({ ...column, width: [0.38, 0.09, 0.15, 0.15, 0.1, 0.13][index]! }))
      : table.columns, rows: table.rows, notes: table.notes ?? [] },
    totals,
    bank: iban ? { title: required(language, "Datos bancarios", "Bank details"), cells: [
      { label: "IBAN", value: ibanGroups(iban), large: true },
      ...bic ? [{ label: "SWIFT/BIC", value: bic }] : [],
      { label: said(language, "Divisa del pago", "Payment currency"), value: currency },
      { label: said(language, "Beneficiario", "Beneficiary"), value: row(said(language, "Beneficiario", "Beneficiary")) ?? issuerParty.name },
      ...extra.bank ? [{ label: said(language, "Banco del beneficiario", "Beneficiary bank"), value: extra.bank }] : [],
    ] } : null,
    note: note ? { title: required(language, "Nota", "Note"), lines: note.rows.map(item => item.value) } : null,
    signature: { title: required(language, "Firma", "Signature"), name: extra.signer ?? issuerParty.name },
    footer: { left: `${issuerParty.name}${taxLine ? ` · NIF ${taxLine.slice("NIF/VAT: ".length).replace(/ \([A-Z]{2}\)$/u, "")}` : ""}`, right: document.footer },
  };
}

/** Every text of form 2 (what the font must print). */
export function formText(form: InvoiceForm): string[] {
  return [form.issuer.title, form.issuer.name, ...form.issuer.lines, form.title, form.number, form.numberLabel,
    ...form.qr ? ["QR tributario:", "VERI*FACTU"] : [],
    form.plate.label, form.plate.total, ...form.plate.cells.flatMap(cell => [cell.label, cell.value]),
    form.recipient.title, form.recipient.name, ...form.recipient.lines, form.datesTitle, ...form.dates.flatMap(row => [row.label, row.value]),
    ...form.table.columns.map(column => column.title), ...form.table.rows.flatMap(row => row.cells), ...form.table.notes,
    ...form.totals.flatMap(row => [row.label, row.value]), ...form.bank ? [form.bank.title, ...form.bank.cells.flatMap(cell => [cell.label, cell.value])] : [],
    ...form.note ? [form.note.title, ...form.note.lines] : [], form.signature.title, form.signature.name, form.footer.left,
    form.footer.right.replace("{page}", "1").replace("{pages}", "1")];
}

