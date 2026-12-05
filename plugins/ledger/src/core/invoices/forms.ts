// Printed forms of the invoice and the documents at it (K1c), as lines of text in Spanish — the language of the
// documents the autónomo issues. An invoice carries what RD 1619/2012 art. 6 asks for
// (https://www.boe.es/buscar/act.php?id=BOE-A-2012-14696#a6): number and series, date of issue, issuer and recipient
// (name, NIF/VAT number, address — 6.1.d, 6.1.e), the description, the base, the IVA rate and the quota apart (6.1.f–h)
// or the mention why there is none: «inversión del sujeto pasivo» (6.1.m) for an EU business; for a service located
// outside Spain (no letter of 6.1 names it; art. 2.1 and 2.3.b of the same decree bring non-located operations into
// invoicing) the place-of-supply rule, art. 69 Ley 37/1992 (https://www.boe.es/buscar/act.php?id=BOE-A-1992-28740#a69).
// A rectifying invoice (art. 15, https://www.boe.es/buscar/act.php?id=BOE-A-2012-14696#a15) names the invoice it
// corrects (15.4) and states the correction itself — base, rate and quota line by line, whatever the sign (15.5).
import { lineQuota, rectificationLaw, type InvoiceView, type RectificationGround, type VatRate } from "./model.ts";

export type Party = { name: string; taxId: string | null; address: string | null; country: string | null };
/**
 * `treatment` — what a line «по клиенту» resolves to for this recipient (core/spain-tax/clients.ts); `unknown` is
 * never printed: the issue is refused before (invoices/prints.ts).
 */
export type FormParties = { issuer: Party; recipient: Party; treatment: "domestic" | "eu_b2b" | "non_eu" | "unknown";
  /** The payment block of an invoice to the client: IBAN, BIC, due date (absent on an invoice issued before). */
  payment?: { iban?: string; bic?: string; dueOn?: string } };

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

/** Why a line carries no Spanish IVA, as the invoice must say (RD 1619/2012 art. 6.1.m; art. 69 Ley 37/1992). */
export const noVatReason = {
  eu_b2b: "Inversión del sujeto pasivo: art. 196 Directiva 2006/112/CE",
  non_eu: "Operación no sujeta al IVA español: art. 69 Ley 37/1992 (lugar de realización del servicio)",
} as const;

/** The regime a line prints under: its own, or for «по клиенту» what it resolves to for the recipient. */
export function lineRegime(line: { vat: string; rate?: string | null }, treatment: FormParties["treatment"]) {
  if (line.rate) return "domestic" as const;
  const regime = line.vat === "client" ? treatment : line.vat;
  return regime === "eu_b2b" || regime === "non_eu" ? regime : "unknown" as const;
}

/** The IVA row of a line: the rate and quota, or the mention why there is no Spanish IVA. */
function vatRow(line: { vat: string; rate?: string | null }, quota: string | null, currency: string, treatment: FormParties["treatment"]) {
  const regime = lineRegime(line, treatment);
  if (regime === "domestic") return `  IVA ${line.rate} %: ${money(quota ?? "0", currency)}`;
  if (regime === "unknown") throw new Error("Режим IVA строки не определён: выпуск должен был отказать.");
  return `  ${noVatReason[regime]}`;
}

function lineRows(invoice: InvoiceView, parties: FormParties) {
  return invoice.lines.flatMap(line => [
    `- ${line.description}`,
    ...line.compensationKind === "suplido" ? [`  Importe: ${money(line.minor, invoice.currency)}`,
      "  Suplido: art. 78.Tres.3.º Ley 37/1992, fuera de la base imponible"]
      : [`  Base imponible: ${money(line.minor, invoice.currency)}`, vatRow(line, line.vatMinor ?? null, invoice.currency, parties.treatment)],
  ]);
}

/** The invoice: number and series, date, parties, lines with base and IVA or its reason, totals. */
export function invoiceForm(invoice: InvoiceView, parties: FormParties) {
  const base = invoice.baseMinor ?? invoice.totalMinor;
  const retained = invoice.retention?.minor ?? "0";
  const suplidos = invoice.lines.reduce((sum, line) => sum + (line.compensationKind === "suplido" ? BigInt(line.minor) : 0n), 0n);
  return [
    "FACTURA",
    `Número: ${invoice.reference ?? invoice.number}`,
    `Fecha de expedición: ${day(invoice.issuedOn)}${invoice.period ? ` | Periodo: ${invoice.period}` : ""}`,
    // RD 1619/2012 art. 6.1.i: the operation's date when it differs from the issue's (tax audit 20).
    ...invoice.operationOn && invoice.operationOn !== invoice.issuedOn ? [`Fecha de operación: ${day(invoice.operationOn)}`] : [],
    "",
    ...party("Emisor", parties.issuer),
    ...party("Destinatario", parties.recipient),
    "",
    "Conceptos:",
    ...lineRows(invoice, parties),
    "",
    `Base imponible total: ${money(base, invoice.currency)}`,
    `Cuota de IVA: ${money((BigInt(invoice.totalMinor) + BigInt(retained) - BigInt(base) - suplidos).toString(), invoice.currency)}`,
    ...suplidos ? [`Suplidos: ${money(suplidos.toString(), invoice.currency)}`] : [],
    `Total factura: ${money((BigInt(invoice.totalMinor) + BigInt(retained)).toString(), invoice.currency)}`,
    // The client's IRPF retention (tax audit 24): withheld from the fee, paid by the client to the treasury.
    ...invoice.retention ? [`Retención IRPF ${invoice.retention.rate} %: -${money(invoice.retention.minor, invoice.currency)}`,
      `Total a pagar: ${money(invoice.totalMinor, invoice.currency)}`] : [],
    ...invoice.note ? ["", `Nota: ${invoice.note}`] : [],
    ...parties.payment && (parties.payment.iban || parties.payment.dueOn) ? ["", "Forma de pago: transferencia bancaria",
      ...parties.payment.iban ? [`IBAN: ${parties.payment.iban}`] : [], ...parties.payment.bic ? [`BIC: ${parties.payment.bic}`] : [],
      ...parties.payment.dueOn ? [`Vencimiento: ${day(parties.payment.dueOn)}`] : []] : [],
  ];
}

/**
 * A rectifying invoice: its number in the R series, the invoice it corrects (number and date), the reason, and line by
 * line the corrected base with its rate and quota (or the mention without IVA); a whole void corrects what each line
 * has left after the earlier rectifications.
 */
export function rectificationForm(invoice: InvoiceView, rectification: { reference: string; on: string; reason: string; amountMinor: string;
  lines: readonly { index: number; minor: string }[] | null; ground?: RectificationGround; type?: string }, parties: FormParties) {
  // The corrections before this one: the line's base it starts from (its quota is the difference of accumulated quotas).
  const all = invoice.rectifications ?? [];
  const at = all.findIndex(row => row.reference === rectification.reference);
  const earlier = (at >= 0 ? all.slice(0, at) : all).flatMap(row => row.lines ?? []);
  const leftOf = (index: number, rows: readonly { index: number; minor: string }[]) => BigInt(invoice.lines[index]?.minor ?? "0")
    + rows.filter(row => row.index === index).reduce((sum, row) => sum + BigInt(row.minor), 0n);
  const lines = rectification.lines ?? invoice.lines.map((_, index) => ({ index, minor: (-leftOf(index, all.flatMap(row => row.lines ?? []))).toString() }))
    .filter(row => row.minor !== "0");
  let base = 0n;
  let quota = 0n;
  const rows = lines.flatMap(line => {
    const source = invoice.lines[line.index];
    const before = leftOf(line.index, rectification.lines === null ? all.flatMap(row => row.lines ?? []) : earlier);
    const fixed = { rate: (source?.rate ?? null) as VatRate | null, vatMinor: source?.vatMinor ?? "0" };
    const lineQuotaMinor = source?.rate ? (BigInt(lineQuota(source.minor, fixed, before + BigInt(line.minor)))
      - BigInt(lineQuota(source.minor, fixed, before))).toString() : null;
    base += BigInt(line.minor);
    quota += BigInt(lineQuotaMinor ?? "0");
    return [`- ${source?.description ?? `Línea ${line.index + 1}`}`, `  Base imponible: ${money(line.minor, invoice.currency)}`,
      vatRow(source ?? { vat: "client" }, lineQuotaMinor, invoice.currency, parties.treatment)];
  });
  return [
    "FACTURA RECTIFICATIVA",
    `Número: ${rectification.reference}`,
    `Fecha de expedición: ${day(rectification.on)}`,
    `Rectifica la factura: ${invoice.reference ?? invoice.number} de ${day(invoice.issuedOn)}`,
    `Motivo: ${rectification.reason}`,
    // The type and the legal ground (tax audit 21, K2): Ledger rectifies by differences.
    rectification.type ? `Tipo: ${rectification.type} · rectificación por diferencias` : "Rectificación por diferencias",
    ...rectification.ground ? [`Motivo legal: ${rectificationLaw[rectification.ground]}`] : [],
    "",
    ...party("Emisor", parties.issuer),
    ...party("Destinatario", parties.recipient),
    "",
    "Rectificación:",
    ...rectification.lines === null ? ["- Anulación total de la factura rectificada"] : [],
    ...rows,
    "",
    `Base imponible de la rectificación: ${money(base.toString(), invoice.currency)}`,
    `Cuota de IVA de la rectificación: ${money(quota.toString(), invoice.currency)}`,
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
      // The issuer's document: the client's acceptance is its signature, not this text (tax audit, documents).
      "", "Documento emitido por el prestador.", "No acredita la conformidad del cliente salvo su firma.",
      "", "Conforme, el cliente (firma y fecha):"];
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
