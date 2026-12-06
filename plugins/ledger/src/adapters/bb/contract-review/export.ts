// The protocol of disagreements as files, with the identifiers already put back: XLSX — a heading (the contract, the
// parties by their roles, the date), the table «№ / Пункт / Редакция контрагента / Редакция <владельца> / Обоснование» and
// the place for signatures; PDF — the same document laid out by the invoices' printer (`layoutPdf`, embedded DejaVu Sans):
// a real table whose header repeats on every page. A character the font has not is printed as «□». No «не юридическое
// заключение» inside: the parties sign the protocol (the owner reads the plate before the download).
import { layoutPdf } from "../billing/layout-pdf.ts";
import { font } from "../billing/pdf.ts";
import { writeXlsx } from "../export/xlsx.ts";
import { ownerRoleLabels, type ReviewProfile } from "../../../core/contract-review/contract.ts";
import { unconfirmedNote } from "../../../core/contract-review/protocol.ts";

export type ProtocolHeader = { reference: string; ownerName: string; counterpartyName: string; date: string; ownerRole: ReviewProfile["ownerRole"];
  counterpartyRole: string };
export type ProtocolRow = { number: number; clause: string; counterparty: string; proposed: string; reason: string; clauseUnconfirmed?: boolean };
const clauseCell = (row: ProtocolRow) => row.clauseUnconfirmed ? `${row.clause}*` : row.clause;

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

/** Characters the documents' font has not (and controls but a line break) become «□»: a protocol always prints. */
function printable(text: string) {
  const face = font();
  return [...text.replace(/\t/gu, "    ")].map(char => char === "\n" || (char.codePointAt(0)! >= 0x20 && char.codePointAt(0) !== 0x7f
    && face.glyphOf(char.codePointAt(0)!)) ? char : "□").join("");
}

export function protocolPdf(header: ProtocolHeader, rows: readonly ProtocolRow[]): Buffer {
  const [title, reference, owner, counterparty, date] = heading(header).map(printable);
  const notes = rows.some(row => row.clauseUnconfirmed) ? [unconfirmedNote] : [];
  // Page numbers at the foot, away from the table (a label never glues to them).
  return layoutPdf({ language: "es", footer: "стр. {page} из {pages}", blocks: [
    { kind: "title", text: title },
    { kind: "facts", rows: [{ label: "Договор", value: reference.replace(/^к договору /u, "") }, { label: "Стороны", value: `${owner}\n${counterparty}` },
      { label: "Дата", value: date.replace(/^Дата: /u, "") }] },
    { kind: "table", label: "Протокол разногласий", columns: columns(header).map((name, index) => ({ title: printable(name), align: "start" as const,
      width: [0.05, 0.1, 0.3, 0.3, 0.25][index] })),
    rows: rows.map(row => ({ cells: [String(row.number), clauseCell(row), row.counterparty, row.proposed, row.reason].map(printable) })), notes },
    { kind: "section", title: "Подписи", rows: signatures(header).map(value => ({ value: printable(value) })) },
  ] });
}

export function protocolXlsx(header: ProtocolHeader, rows: readonly ProtocolRow[]): Buffer {
  return writeXlsx([{ name: "Протокол", rows: [
    ...heading(header).map(line => [line]), [],
    columns(header),
    ...rows.map(row => [row.number, clauseCell(row), row.counterparty, row.proposed, row.reason]),
    ...rows.some(row => row.clauseUnconfirmed) ? [[unconfirmedNote]] : [],
    [], ...signatures(header).map(line => [line]),
  ] }]);
}
