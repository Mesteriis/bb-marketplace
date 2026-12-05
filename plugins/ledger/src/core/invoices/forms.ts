// Printed forms of the invoice and the documents at it (K1c), as lines of text in Spanish — the language of the
// documents the autónomo issues. An invoice carries what RD 1619/2012 art. 6 asks for: number and series, date of issue,
// issuer and recipient (name, NIF/VAT number, address), the description, the base, the IVA rate and quota or the reason
// for no IVA, the total. A rectifying invoice adds what art. 15 asks for: which invoice it corrects and why.
import type { InvoiceView } from "./model.ts";

export type Party = { name: string; taxId: string | null; address: string | null; country: string | null };
export type FormParties = { issuer: Party; recipient: Party };

const places = (currency: string) => currency === "JPY" ? 0 : 2;
export function money(minor: string, currency: string) {
  const negative = minor.startsWith("-");
  const digits = (negative ? minor.slice(1) : minor).padStart(places(currency) + 1, "0");
  const whole = places(currency) ? `${digits.slice(0, -places(currency))},${digits.slice(-places(currency))}` : digits;
  return `${negative ? "-" : ""}${whole} ${currency}`;
}
const day = (date: string) => date.split("-").reverse().join("/");
const party = (title: string, value: Party) => [
  `${title}: ${value.name}`,
  `  NIF/VAT: ${value.taxId ?? "-"}${value.country ? ` (${value.country})` : ""}`,
  ...value.address ? [`  Domicilio: ${value.address}`] : [],
];

/** Why a line carries no Spanish IVA, as the invoice must say (art. 6.1.j RD 1619/2012). */
const noVatReason: Record<string, string> = {
  eu_b2b: "Inversión del sujeto pasivo: art. 196 Directiva 2006/112/CE",
  non_eu: "Operación no sujeta: art. 69 LIVA",
  client: "Sin IVA español",
};

function lineRows(invoice: InvoiceView) {
  return invoice.lines.flatMap(line => [
    `- ${line.description}`,
    `  Base imponible: ${money(line.minor, invoice.currency)}`,
    line.rate ? `  IVA ${line.rate} %: ${money(line.vatMinor ?? "0", invoice.currency)}` : `  ${noVatReason[line.vat] ?? noVatReason.client}`,
  ]);
}

/** The invoice: number and series, date, parties, lines with base and IVA or its reason, totals. */
export function invoiceForm(invoice: InvoiceView, parties: FormParties) {
  const base = invoice.baseMinor ?? invoice.totalMinor;
  return [
    "FACTURA",
    `Número: ${invoice.reference ?? invoice.number}`,
    `Fecha de expedición: ${day(invoice.issuedOn)}${invoice.period ? ` | Periodo: ${invoice.period}` : ""}`,
    "",
    ...party("Emisor", parties.issuer),
    ...party("Destinatario", parties.recipient),
    "",
    "Conceptos:",
    ...lineRows(invoice),
    "",
    `Base imponible total: ${money(base, invoice.currency)}`,
    `Cuota de IVA: ${money((BigInt(invoice.totalMinor) - BigInt(base)).toString(), invoice.currency)}`,
    `Total factura: ${money(invoice.totalMinor, invoice.currency)}`,
    ...invoice.note ? ["", `Nota: ${invoice.note}`] : [],
  ];
}

/** A rectifying invoice: its number in the R series, the invoice it corrects (number and date), the reason, the amounts. */
export function rectificationForm(invoice: InvoiceView, rectification: { reference: string; on: string; reason: string; amountMinor: string;
  lines: readonly { index: number; minor: string }[] | null }, parties: FormParties) {
  return [
    "FACTURA RECTIFICATIVA",
    `Número: ${rectification.reference}`,
    `Fecha de expedición: ${day(rectification.on)}`,
    `Rectifica la factura: ${invoice.reference ?? invoice.number} de ${day(invoice.issuedOn)}`,
    `Motivo: ${rectification.reason}`,
    "",
    ...party("Emisor", parties.issuer),
    ...party("Destinatario", parties.recipient),
    "",
    "Rectificación:",
    ...rectification.lines === null
      ? ["- Anulación total de la factura rectificada"]
      : rectification.lines.flatMap(line => {
        const source = invoice.lines[line.index];
        return [`- ${source?.description ?? `Línea ${line.index + 1}`}`, `  Base imponible: ${money(line.minor, invoice.currency)}`,
          source?.rate ? `  IVA ${source.rate} %` : `  ${noVatReason[source?.vat ?? "client"] ?? noVatReason.client}`];
      }),
    "",
    `Importe de la rectificación: ${money(rectification.amountMinor, invoice.currency)}`,
  ];
}

/** A document at an invoice: time report, act of work done, compensation annex, payment receipt. */
export function documentForm(invoice: InvoiceView, document: { number: string; kind: string; on: string; content: unknown },
  parties: FormParties) {
  const content = (document.content ?? {}) as Record<string, unknown>;
  const head = (title: string) => [title, `Número: ${document.number}`, `Fecha: ${day(document.on)}`,
    `Factura: ${invoice.reference ?? invoice.number} de ${day(invoice.issuedOn)}`, "", ...party("Emisor", parties.issuer),
    ...party("Cliente", parties.recipient), ""];
  const rows = (content.lines as { description: string; minor: string }[] | undefined) ?? [];
  if (document.kind === "act") {
    return [...head("ACTA DE SERVICIOS PRESTADOS"), ...invoice.period ? [`Periodo: ${invoice.period}`] : [],
      ...rows.map(row => `- ${row.description}: ${money(row.minor, invoice.currency)}`), "",
      `Total: ${money(String(content.totalMinor ?? invoice.totalMinor), invoice.currency)}`,
      "", "Los servicios se han prestado de conformidad."];
  }
  if (document.kind === "compensations") {
    return [...head("ANEXO DE GASTOS REPERCUTIDOS"), ...rows.map(row => `- ${row.description}: ${money(row.minor, invoice.currency)}`), "",
      `Total: ${money(String(content.totalMinor ?? "0"), invoice.currency)}`];
  }
  if (document.kind === "receipt") {
    const currency = String(content.currency ?? invoice.currency);
    return [...head("RECIBO DE PAGO"), `Fecha del pago: ${day(String(content.date ?? document.on))}`,
      `Importe recibido: ${money(String(content.minor ?? "0"), currency)}`,
      `Pendiente tras el pago: ${money(String(content.restAfterMinor ?? "0"), currency)}`];
  }
  // Time report: the month's calculation, line by line (project, seconds, rate).
  const calculation = (content.calculation ?? {}) as { lines?: { projectId: string; rates?: { seconds: number; rate: { minor: string; currency: string } }[] }[] };
  return [...head("INFORME DE TIEMPO"), `Mes: ${String(content.month ?? invoice.period ?? "")} | Versión del cálculo: ${String(content.version ?? "")}`, "",
    ...(calculation.lines ?? []).flatMap(line => [`Proyecto: ${line.projectId}`, ...(line.rates ?? []).map(rate =>
      `  ${(rate.seconds / 3600).toFixed(2)} h a ${money(rate.rate.minor, rate.rate.currency)}/h`)])];
}
