// The protocol of disagreements as files, with the identifiers already put back: XLSX — a heading (the contract, the
// parties by their roles, the date), the table «№ / Пункт / Редакция контрагента / Редакция <владельца> / Обоснование» and
// the place for signatures; PDF — the same document on the embedded DejaVu Sans of the invoices, the table's rows as
// numbered blocks under the same column names. A character the font has not is printed as «□».
import { documentPdf } from "../billing/pdf.ts";
import { dejaVuSansBase64 } from "../billing/dejavu-sans.ts";
import { parseTrueType, type TrueTypeFont } from "../billing/truetype.ts";
import { writeXlsx } from "../export/xlsx.ts";
import { ownerRoleLabels, type ReviewProfile } from "../../../core/contract-review/contract.ts";

export type ProtocolHeader = { reference: string; ownerName: string; counterpartyName: string; date: string; ownerRole: ReviewProfile["ownerRole"];
  counterpartyRole: string };
export type ProtocolRow = { number: number; clause: string; counterparty: string; proposed: string; reason: string };

const day = (value: string) => value.split("-").reverse().join(".");
const columns = (header: ProtocolHeader) => ["№", "Пункт", "Редакция контрагента", `Редакция ${header.ownerName}`, "Обоснование"];

function heading(header: ProtocolHeader) {
  return [
    "ПРОТОКОЛ РАЗНОГЛАСИЙ",
    `к договору ${header.reference}`,
    `${header.ownerName} — ${ownerRoleLabels[header.ownerRole]}`,
    `${header.counterpartyName} — ${header.counterpartyRole}`,
    `Дата: ${day(header.date)}`,
  ];
}
const signatures = (header: ProtocolHeader) => [`${header.ownerName}: ____________________`, `${header.counterpartyName}: ____________________`];

let font: TrueTypeFont | undefined;
/** Characters the documents' font has not (and controls but a line break) become «□»: a protocol always prints. */
function printable(text: string) {
  const face = font ??= parseTrueType(Buffer.from(dejaVuSansBase64, "base64"));
  return [...text.replace(/\t/gu, "    ")].map(char => char === "\n" || (char.codePointAt(0)! >= 0x20 && char.codePointAt(0) !== 0x7f
    && face.glyphOf(char.codePointAt(0)!)) ? char : "□").join("");
}

export function protocolPdf(header: ProtocolHeader, rows: readonly ProtocolRow[]): Buffer {
  const [number, clause, counterparty, own, reason] = columns(header);
  const lines = [...heading(header), "",
    ...rows.flatMap(row => [`${number} ${row.number} · ${clause}: ${row.clause}`, `${counterparty}:`, `  ${row.counterparty}`, `${own}:`,
      `  ${row.proposed}`, `${reason}:`, `  ${row.reason}`, ""]),
    "", ...signatures(header)];
  return documentPdf(lines.map(printable));
}

export function protocolXlsx(header: ProtocolHeader, rows: readonly ProtocolRow[]): Buffer {
  return writeXlsx([{ name: "Протокол", rows: [
    ...heading(header).map(line => [line]), [],
    columns(header),
    ...rows.map(row => [row.number, row.clause, row.counterparty, row.proposed, row.reason]),
    [], ...signatures(header).map(line => [line]),
  ] }]);
}
