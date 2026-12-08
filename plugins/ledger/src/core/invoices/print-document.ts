// The printed invoice, rectifying invoice and documents at an invoice (K1c, small slice 2) as a structured document: blocks
// of facts, the parties side by side, a table of lines, totals and the payment, laid out on A4 by the adapter
// (billing/layout-pdf.ts). The language is the contract's (`documentLanguage`): by default Spanish for a Spanish client and
// English for any other. What RD 1619/2012 art. 6 asks for is always named in Spanish — on an English document with the
// English beside it — and so are the tax mentions (consolidated text of 31.03.2026,
// https://www.boe.es/buscar/act.php?id=BOE-A-2012-14696#a6):
// 6.1.a número y serie; b fecha de expedición; c nombre o razón social and d NIF of issuer and recipient; e domicilio;
// f descripción, «precio unitario sin Impuesto» and the base; g tipo; h cuota «por separado»; i fecha de las operaciones
// when it differs from the issue; m «inversión del sujeto pasivo». A service located outside Spain (art. 69 Ley 37/1992)
// is named as not subject; a suplido as out of the base (art. 78.Tres.3.º). A rectifying invoice names the invoice it
// corrects (art. 15.4) and states the correction itself, whatever its sign (art. 15.5).
import { lineRegime, noVatReason, type FormParties, type Party } from "./forms.ts";
import { lineQuota, rectificationLaw, type InvoiceView, type RectificationGround, type VatRate } from "./model.ts";
import { quantityText, unitPriceText } from "./line-quantity.ts";

export type DocumentLanguage = "en" | "es";
export const documentLanguages = ["en", "es"] as const;

/** The contract's language, or by default Spanish for a Spanish recipient and English for any other. */
export function documentLanguageOf(chosen: DocumentLanguage | undefined, recipientCountry: string | null) {
  return chosen ?? (recipientCountry === "ES" ? "es" : "en");
}

export type TableColumn = { title: string; align: "start" | "end"; width: number };
export type TableRow = { cells: string[] };
export type DocumentBlock =
  | { kind: "title"; text: string; subtitle?: string }
  | { kind: "facts"; rows: { label: string; value: string }[] }
  | { kind: "parties"; parties: { title: string; lines: string[] }[] }
  /** `notes` — the footnotes under the table: each tax mention once, its marker in the rows it applies to. */
  | { kind: "table"; label: string; columns: TableColumn[]; rows: TableRow[]; notes?: string[] }
  | { kind: "totals"; rows: { label: string; value: string; strong?: boolean }[] }
  | { kind: "section"; title: string; rows: { label?: string; value: string }[] };
/** A printed document: its blocks and what each page's foot says (`{page}` and `{pages}` filled in by the layout). */
export type PrintDocument = { language: DocumentLanguage; blocks: DocumentBlock[]; footer: string };

/** A field label in the document's language. */
const said = (language: DocumentLanguage, es: string, en: string) => language === "es" ? es : en;
/** A requisite of RD 1619/2012 art. 6 or a tax mention: Spanish, with the English beside on an English document. */
const required = (language: DocumentLanguage, es: string, en: string) => language === "es" ? es : `${en} / ${es}`;

const places = (currency: string) => currency === "JPY" ? 0 : 2;
/** An amount with its currency, grouped as the language writes it: `1.234,56 EUR` or `1,234.56 EUR`. */
export function amountText(minor: string | bigint, currency: string, language: DocumentLanguage) {
  const value = String(minor);
  const negative = value.startsWith("-");
  const digits = (negative ? value.slice(1) : value).padStart(places(currency) + 1, "0");
  const whole = places(currency) ? digits.slice(0, -places(currency)) : digits;
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/gu, language === "es" ? "." : ",");
  const fraction = places(currency) ? `${language === "es" ? "," : "."}${digits.slice(-places(currency))}` : "";
  return `${negative ? "-" : ""}${grouped}${fraction} ${currency}`;
}
const dayText = (date: string) => date.split("-").reverse().join("/");

/** The English of each tax mention, printed beside the Spanish on an English document. */
const mentionInEnglish = {
  eu_b2b: "Reverse charge: the recipient accounts for the VAT",
  non_eu: "Not subject to Spanish VAT: place of supply outside Spain",
  suplido: "Disbursement in the client's name, outside the taxable base",
} as const;
const suplidoMention = "Suplido: art. 78.Tres.3.º Ley 37/1992, fuera de la base imponible";
const mention = (language: DocumentLanguage, kind: keyof typeof mentionInEnglish, spanish: string) =>
  language === "es" ? spanish : `${spanish} (${mentionInEnglish[kind]})`;

function partyBlock(language: DocumentLanguage, issuer: Party, recipient: Party, recipientTitle?: { es: string; en: string }): DocumentBlock {
  const lines = (value: Party) => [value.name, `NIF/VAT: ${value.taxId ?? "-"}${value.country ? ` (${value.country})` : ""}`,
    ...value.address ? value.address.split(/\r\n|\r|\n/u) : []];
  return { kind: "parties", parties: [
    { title: required(language, "Emisor", "Issuer"), lines: lines(issuer) },
    { title: required(language, recipientTitle?.es ?? "Destinatario", recipientTitle?.en ?? "Recipient"), lines: lines(recipient) },
  ] };
}

/** The columns of the lines' table: description, quantity, unit price without tax, base, rate, quota (art. 6.1.f–h). */
function lineColumns(language: DocumentLanguage): TableColumn[] {
  return [
    { title: required(language, "Concepto", "Description"), align: "start", width: 0.36 },
    { title: said(language, "Cant.", "Qty"), align: "end", width: 0.06 },
    { title: required(language, "Precio unitario", "Unit price"), align: "end", width: 0.16 },
    { title: required(language, "Base imponible", "Taxable base"), align: "end", width: 0.16 },
    { title: required(language, "Tipo IVA", "VAT rate"), align: "end", width: 0.1 },
    { title: required(language, "Cuota IVA", "VAT amount"), align: "end", width: 0.16 },
  ];
}

type Line = InvoiceView["lines"][number];
type DraftRow = { cells: string[]; mention?: string };
/** A row of the table: a line with Spanish IVA prints its rate and quota; one without, the mention why (as a footnote). */
function lineRow(line: Pick<Line, "description" | "vat" | "rate" | "compensationKind" | "quantity" | "unitPrice">, minor: string, quota: string | null,
  currency: string, parties: FormParties, language: DocumentLanguage): DraftRow {
  const money = (value: string | bigint) => amountText(value, currency, language);
  // A line with its quantity and unit price prints them; one without, 1 × its sum as before.
  const [count, price] = line.quantity && line.unitPrice !== undefined
    ? [quantityText(line.quantity, language), unitPriceText(line.unitPrice, currency, language)] : ["1", money(minor)];
  if (line.compensationKind === "suplido") {
    return { cells: [line.description, count, price, "—", "—", "—"], mention: mention(language, "suplido", suplidoMention) };
  }
  const regime = lineRegime(line, parties.treatment);
  if (regime === "domestic") return { cells: [line.description, count, price, money(minor), `${line.rate} %`, money(quota ?? "0")] };
  if (regime === "unknown") throw new Error("Режим IVA строки не определён: выпуск должен был отказать.");
  return { cells: [line.description, count, price, money(minor), "—", "—"], mention: mention(language, regime, noVatReason[regime]) };
}

const markers = ["¹", "²", "³", "⁴"];
/** The rows with the marker of their mention in the rate column, and the mentions once each, in order. */
function footnoted(rows: readonly DraftRow[]): { rows: TableRow[]; notes: string[] } {
  const notes = [...new Set(rows.flatMap(row => row.mention ? [row.mention] : []))];
  return { notes: notes.map((note, index) => `${markers[index]} ${note}`), rows: rows.map(row => !row.mention ? { cells: row.cells }
    : { cells: row.cells.map((cell, index) => index === 4 ? `${cell} ${markers[notes.indexOf(row.mention!)]}` : cell) }) };
}

/** The quota of each Spanish rate among the rows, for the totals (one row per rate). */
function quotasByRate(rows: readonly { rate: VatRate | null | undefined; quota: bigint }[]) {
  const byRate = new Map<string, bigint>();
  for (const row of rows) if (row.rate) byRate.set(row.rate, (byRate.get(row.rate) ?? 0n) + row.quota);
  return [...byRate].sort(([a], [b]) => Number(b) - Number(a));
}

const footer = (language: DocumentLanguage, number: string) => `${number} · ${said(language, "Página", "Page")} {page} ${said(language, "de", "of")} {pages}`;

/** The invoice: number, dates, parties, the table of lines, totals by rate, the retention, the payment. */
export function invoiceDocument(invoice: InvoiceView, parties: FormParties, language: DocumentLanguage): PrintDocument {
  const money = (value: string | bigint) => amountText(value, invoice.currency, language);
  const number = invoice.reference ?? invoice.number;
  const retained = BigInt(invoice.retention?.minor ?? "0");
  const suplidos = invoice.lines.reduce((sum, line) => sum + (line.compensationKind === "suplido" ? BigInt(line.minor) : 0n), 0n);
  const base = BigInt(invoice.baseMinor ?? invoice.totalMinor);
  const quota = BigInt(invoice.totalMinor) + retained - base - suplidos;
  const rates = quotasByRate(invoice.lines.filter(line => line.compensationKind !== "suplido")
    .map(line => ({ rate: line.rate, quota: BigInt(line.vatMinor ?? "0") })));
  const payment = parties.payment;
  const blocks: DocumentBlock[] = [
    { kind: "title", text: required(language, "FACTURA", "INVOICE") },
    { kind: "facts", rows: [
      { label: required(language, "Número de factura", "Invoice number"), value: number },
      { label: required(language, "Fecha de expedición", "Issue date"), value: dayText(invoice.issuedOn) },
      // Art. 6.1.i: the operation's date only when it differs from the issue's.
      ...invoice.operationOn && invoice.operationOn !== invoice.issuedOn
        ? [{ label: required(language, "Fecha de operación", "Date of supply"), value: dayText(invoice.operationOn) }] : [],
      ...invoice.period ? [{ label: said(language, "Periodo", "Period"), value: invoice.period }] : [],
    ] },
    partyBlock(language, parties.issuer, parties.recipient),
    { kind: "table", label: said(language, "Conceptos", "Lines"), columns: lineColumns(language),
      ...footnoted(invoice.lines.map(line => lineRow(line, line.minor, line.vatMinor ?? null, invoice.currency, parties, language))) },
    { kind: "totals", rows: [
      { label: required(language, "Base imponible total", "Total taxable base"), value: money(base) },
      ...rates.length > 1 ? rates.map(([rate, sum]) => ({ label: required(language, `Cuota IVA ${rate} %`, `VAT ${rate} %`), value: money(sum) })) : [],
      { label: required(language, "Cuota IVA total", "Total VAT"), value: money(quota) },
      ...suplidos ? [{ label: said(language, "Suplidos", "Disbursements"), value: money(suplidos) }] : [],
      { label: required(language, "Total factura", "Invoice total"), value: money(BigInt(invoice.totalMinor) + retained), strong: !invoice.retention },
      // The client's IRPF retention (RIRPF art. 95): withheld from the fee and paid by the client to the treasury.
      ...invoice.retention ? [{ label: required(language, `Retención IRPF ${invoice.retention.rate} %`, `IRPF withholding ${invoice.retention.rate} %`),
        value: money(-retained) }, { label: said(language, "Total a pagar", "Amount due"), value: money(invoice.totalMinor), strong: true }] : [],
    ] },
    // The payment: the settlement account of the contract, printed in the PDF only (never in a journal), the due date and
    // what the transfer should say.
    ...payment && (payment.iban || payment.dueOn) ? [{ kind: "section" as const, title: said(language, "Pago", "Payment"), rows: [
      { label: said(language, "Forma de pago", "Payment method"), value: said(language, "transferencia bancaria", "bank transfer") },
      ...payment.iban ? [{ label: said(language, "Beneficiario", "Beneficiary"), value: parties.issuer.name }, { label: "IBAN", value: payment.iban }] : [],
      ...payment.bic ? [{ label: "BIC", value: payment.bic }] : [],
      ...payment.dueOn ? [{ label: said(language, "Vencimiento", "Due date"), value: dayText(payment.dueOn) }] : [],
      { label: said(language, "Concepto de la transferencia", "Payment reference"), value: `${said(language, "Factura", "Invoice")} ${number}` },
    ] }] : [],
    ...invoice.note ? [{ kind: "section" as const, title: said(language, "Nota", "Note"), rows: invoice.note.split(/\r\n|\r|\n/u).map(value => ({ value })) }] : [],
  ];
  return { language, blocks, footer: footer(language, number) };
}

/**
 * A rectifying invoice: its number in the R series, the invoice it corrects (number and date, art. 15.4), its type and
 * ground, the reason, and line by line the correction — base, rate and quota whatever the sign (art. 15.5); a whole void
 * corrects what each line has left after the earlier rectifications.
 */
export function rectificationDocument(invoice: InvoiceView, rectification: { reference: string; on: string; reason: string; amountMinor: string;
  lines: readonly { index: number; minor: string }[] | null; ground?: RectificationGround; type?: string }, parties: FormParties,
  language: DocumentLanguage): PrintDocument {
  const money = (value: string | bigint) => amountText(value, invoice.currency, language);
  const all = invoice.rectifications ?? [];
  const at = all.findIndex(row => row.reference === rectification.reference);
  const earlier = (at >= 0 ? all.slice(0, at) : all).flatMap(row => row.lines ?? []);
  const leftOf = (index: number, rows: readonly { index: number; minor: string }[]) => BigInt(invoice.lines[index]?.minor ?? "0")
    + rows.filter(row => row.index === index).reduce((sum, row) => sum + BigInt(row.minor), 0n);
  const lines = rectification.lines ?? invoice.lines.map((_, index) => ({ index, minor: (-leftOf(index, all.flatMap(row => row.lines ?? []))).toString() }))
    .filter(row => row.minor !== "0");
  let base = 0n;
  const quotas: { rate: VatRate | null; quota: bigint }[] = [];
  const rows = lines.map(line => {
    const source = invoice.lines[line.index];
    const before = leftOf(line.index, rectification.lines === null ? all.flatMap(row => row.lines ?? []) : earlier);
    const fixed = { rate: (source?.rate ?? null) as VatRate | null, vatMinor: source?.vatMinor ?? "0" };
    const quota = source?.rate ? BigInt(lineQuota(source.minor, fixed, before + BigInt(line.minor))) - BigInt(lineQuota(source.minor, fixed, before)) : null;
    if (source?.compensationKind !== "suplido") base += BigInt(line.minor);
    quotas.push({ rate: fixed.rate, quota: quota ?? 0n });
    // A correction is a sum, not the line's quantity: it prints 1 × the correction, as before.
    const { quantity: _, unitPrice: __, ...corrected } = source ?? { description: `Línea ${line.index + 1}`, vat: "client" as const };
    return lineRow(corrected, line.minor, quota === null ? null : quota.toString(), invoice.currency,
      parties, language);
  });
  const quota = quotas.reduce((sum, row) => sum + row.quota, 0n);
  const rates = quotasByRate(quotas);
  const target = invoice.reference ?? invoice.number;
  return { language, footer: footer(language, rectification.reference), blocks: [
    { kind: "title", text: required(language, "FACTURA RECTIFICATIVA", "CORRECTIVE INVOICE") },
    { kind: "facts", rows: [
      { label: required(language, "Número de factura", "Invoice number"), value: rectification.reference },
      { label: required(language, "Fecha de expedición", "Issue date"), value: dayText(rectification.on) },
      { label: required(language, "Factura rectificada", "Corrected invoice"), value: `${target} ${said(language, "de", "of")} ${dayText(invoice.issuedOn)}` },
      // The type and the legal ground (tax audit 21, K2): Ledger rectifies by differences.
      { label: required(language, "Tipo", "Type"), value: rectification.type
        ? `${rectification.type} · ${required(language, "rectificación por diferencias", "by differences")}`
        : required(language, "rectificación por diferencias", "by differences") },
      ...rectification.ground ? [{ label: required(language, "Motivo legal", "Legal ground"), value: rectificationLaw[rectification.ground] }] : [],
      { label: said(language, "Motivo", "Reason"), value: rectification.reason },
    ] },
    partyBlock(language, parties.issuer, parties.recipient),
    { kind: "table", label: required(language, "Rectificación", "Correction"), columns: lineColumns(language), ...footnoted([
      ...rectification.lines === null ? [{ cells: [required(language, "Anulación total de la factura rectificada", "Whole invoice cancelled"), "", "", "", "", ""] }] : [],
      ...rows,
    ]) },
    { kind: "totals", rows: [
      { label: required(language, "Base imponible de la rectificación", "Taxable base of the correction"), value: money(base) },
      ...rates.length > 1 ? rates.map(([rate, sum]) => ({ label: required(language, `Cuota IVA ${rate} %`, `VAT ${rate} %`), value: money(sum) })) : [],
      { label: required(language, "Cuota IVA de la rectificación", "VAT of the correction"), value: money(quota) },
      { label: required(language, "Importe de la rectificación", "Amount of the correction"), value: money(rectification.amountMinor), strong: true },
    ] },
  ] };
}

const documentTitles = {
  act: { es: "ACTA DE SERVICIOS PRESTADOS", en: "STATEMENT OF SERVICES RENDERED" },
  compensations: { es: "ANEXO DE GASTOS REPERCUTIDOS", en: "ANNEX OF REBILLED EXPENSES" },
  receipt: { es: "RECIBO DE PAGO", en: "PAYMENT RECEIPT" },
  time_report: { es: "INFORME DE TIEMPO", en: "TIME REPORT" },
} as const;

/** A document at an invoice — act, compensation annex, receipt, time report — in the invoice's style and language. */
export function attachedDocument(invoice: InvoiceView, document: { number: string; kind: string; on: string; content: unknown }, parties: FormParties,
  language: DocumentLanguage): PrintDocument {
  const content = (document.content ?? {}) as Record<string, unknown>;
  const kind = (document.kind in documentTitles ? document.kind : "time_report") as keyof typeof documentTitles;
  const title = documentTitles[kind];
  const money = (value: unknown, currency = invoice.currency) => amountText(String(value ?? "0"), currency, language);
  const head: DocumentBlock[] = [
    { kind: "title", text: said(language, title.es, title.en) },
    { kind: "facts", rows: [
      { label: said(language, "Número", "Number"), value: document.number },
      { label: said(language, "Fecha", "Date"), value: dayText(document.on) },
      { label: said(language, "Factura", "Invoice"), value: `${invoice.reference ?? invoice.number} ${said(language, "de", "of")} ${dayText(invoice.issuedOn)}` },
      ...invoice.period && kind !== "receipt" ? [{ label: said(language, "Periodo", "Period"), value: invoice.period }] : [],
    ] },
    partyBlock(language, parties.issuer, parties.recipient, { es: "Cliente", en: "Client" }),
  ];
  const amounts = (rows: readonly { description: string; minor: string }[]): DocumentBlock => ({ kind: "table", label: said(language, "Conceptos", "Lines"),
    columns: [{ title: said(language, "Concepto", "Description"), align: "start", width: 0.75 }, { title: said(language, "Importe", "Amount"), align: "end", width: 0.25 }],
    rows: rows.map(row => ({ cells: [row.description, money(row.minor)] })) });
  const rows = (content.lines as { description: string; minor: string }[] | undefined) ?? [];
  const footerText = footer(language, document.number);
  if (kind === "act") {
    return { language, footer: footerText, blocks: [...head, amounts(rows),
      { kind: "totals", rows: [{ label: said(language, "Total", "Total"), value: money(content.totalMinor ?? invoice.totalMinor), strong: true }] },
      // The issuer's document: the client's acceptance is its signature, not this text (tax audit, documents).
      { kind: "section", title: said(language, "Conformidad", "Acceptance"), rows: [
        { value: said(language, "Documento emitido por el prestador.", "Document issued by the provider.") },
        { value: said(language, "No acredita la conformidad del cliente salvo su firma.", "It does not prove the client's acceptance without its signature.") },
        { value: said(language, "Conforme, el cliente (firma y fecha):", "Accepted by the client (signature and date):") },
      ] }] };
  }
  if (kind === "compensations") {
    return { language, footer: footerText, blocks: [...head, amounts(rows),
      { kind: "totals", rows: [{ label: said(language, "Total", "Total"), value: money(content.totalMinor), strong: true }] }] };
  }
  if (kind === "receipt") {
    const currency = String(content.currency ?? invoice.currency);
    return { language, footer: footerText, blocks: [...head,
      { kind: "facts", rows: [{ label: said(language, "Fecha del pago", "Payment date"), value: dayText(String(content.date ?? document.on)) }] },
      { kind: "totals", rows: [
      { label: said(language, "Importe recibido", "Amount received"), value: money(content.minor, currency), strong: true },
      { label: said(language, "Pendiente tras el pago", "Outstanding after the payment"), value: money(content.restAfterMinor, currency) },
    ] }] };
  }
  // Time report: the month's calculation, line by line (project, hours, rate).
  const calculation = (content.calculation ?? {}) as { lines?: { projectId: string; rates?: { seconds: number; rate: { minor: string; currency: string } }[] }[] };
  return { language, footer: footerText, blocks: [...head,
    { kind: "facts", rows: [{ label: said(language, "Mes", "Month"), value: String(content.month ?? invoice.period ?? "") },
      { label: said(language, "Versión del cálculo", "Calculation version"), value: String(content.version ?? "") }] },
    { kind: "table", label: said(language, "Horas", "Hours"), columns: [
      { title: said(language, "Proyecto", "Project"), align: "start", width: 0.5 }, { title: said(language, "Horas", "Hours"), align: "end", width: 0.2 },
      { title: said(language, "Tarifa por hora", "Hourly rate"), align: "end", width: 0.3 }],
    rows: (calculation.lines ?? []).flatMap(line => (line.rates ?? []).map(rate => ({ cells: [line.projectId,
      (rate.seconds / 3600).toFixed(2).replace(".", language === "es" ? "," : "."), money(rate.rate.minor, rate.rate.currency)] }))) }] };
}

/** Every text of a document, as lines: what the font must print and what a reader finds in it. */
export function documentText(document: PrintDocument): string[] {
  return document.blocks.flatMap(block => {
    switch (block.kind) {
      case "title": return [block.text, ...block.subtitle ? [block.subtitle] : []];
      case "facts": return block.rows.flatMap(row => [row.label, row.value]);
      case "parties": return block.parties.flatMap(party => [party.title, ...party.lines]);
      case "table": return [block.label, ...block.columns.map(column => column.title), ...block.rows.flatMap(row => row.cells), ...block.notes ?? []];
      case "totals": return block.rows.flatMap(row => [row.label, row.value]);
      case "section": return [block.title, ...block.rows.flatMap(row => [...row.label ? [row.label] : [], row.value])];
    }
  }).concat(document.footer.replace("{page}", "1").replace("{pages}", "1"));
}
