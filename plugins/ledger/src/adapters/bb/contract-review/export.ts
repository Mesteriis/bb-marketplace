// The protocol of disagreements as files, with the identifiers already put back: XLSX — a heading (the contract, the
// parties by their roles, the date), the table «№ / Пункт / Редакция контрагента / Редакция <владельца> / Обоснование» and
// the place for signatures; PDF — the same document laid out by the invoices' printer (`layoutPdf`, embedded DejaVu Sans):
// a real table whose header repeats on every page. A character the font has not is printed as «□». No «не юридическое
// заключение» inside: the parties sign the protocol (the owner reads the plate before the download).
import { layoutPdf } from "../billing/layout-pdf.ts";
import { font } from "../billing/pdf.ts";
import { writeXlsx } from "../export/xlsx.ts";
import { ownerRoleLabels, reviewVerdictLabels, type ReviewProfile, type StoredVerdict } from "../../../core/contract-review/contract.ts";
import { lifecycleMissing, type StoredLifecycle } from "../../../core/contract-review/lifecycle.ts";
import { lifecycleCards } from "../../../core/contract-review/lifecycle-view.ts";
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

/** «Расторжение, продление, изменение условий» of the assessment (`section: null` — stored before the section existed) with
 * the reviewer's verdicts: the owner's note beside the protocol, never a part of it. */
export type LifecycleExport = { section: StoredLifecycle | null; verdicts: Readonly<Record<string, StoredVerdict>> };
const ownTitle = "Для вас, не часть протокола";
// The protocol is signed by the parties (review 1): no «не юридическое заключение» anywhere in its file.
const ownNote = "Как расторгнуть, продлить и изменить условия договора — оценка модели, сверьте с договором.";

/** One part as [what, content] rows, in the order of the tab's card. */
function lifecycleRows(value: LifecycleExport) {
  if (!value.section) return [{ title: "Расторжение, продление, изменение условий", rows: [["", lifecycleMissing]] as [string, string][] }];
  return lifecycleCards(value.section).map(card => {
    const verdict = value.verdicts[card.itemId];
    const rows: [string, string][] = [["Статус", card.status], ["Как сделать", card.plain], ...card.lines,
      ...card.grounds.map(([label, text]): [string, string] => [`Основание: ${label}`, text]),
      ...card.clauses.map((row): [string, string] => [`Пункт ${row.clause}`, row.quote]),
      ...card.unquoted ? [["Цитаты", "не подтвердились проверкой: сверьте с договором"] as [string, string]] : [],
      ...card.gaps.map(([what, ask]): [string, string] => [`Чего не хватает: ${what}`, ask]),
      ["Проверяющий", verdict ? `${reviewVerdictLabels[verdict.verdict]} — ${verdict.note}` : "вердикта нет"]];
    return { title: card.title, rows };
  });
}

export function protocolPdf(header: ProtocolHeader, rows: readonly ProtocolRow[], lifecycle?: LifecycleExport): Buffer {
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
    ...lifecycle ? [{ kind: "section" as const, title: printable(ownTitle), rows: [{ value: printable(ownNote) }] },
      ...lifecycleRows(lifecycle).map(part => ({ kind: "section" as const, title: printable(part.title),
        rows: part.rows.map(([label, value]) => ({ ...label ? { label: printable(label) } : {}, value: printable(value) })) }))] : [],
  ] });
}

export function protocolXlsx(header: ProtocolHeader, rows: readonly ProtocolRow[], lifecycle?: LifecycleExport): Buffer {
  const own = lifecycle ? [{ name: "Расторжение и продление", rows: [[`${ownTitle}. ${ownNote}`], [], ["Раздел", "Что", "Содержание"],
    ...lifecycleRows(lifecycle).flatMap(part => part.rows.map(([label, value]) => [part.title, label, value]))] }] : [];
  return writeXlsx([{ name: "Протокол", rows: [
    ...heading(header).map(line => [line]), [],
    columns(header),
    ...rows.map(row => [row.number, clauseCell(row), row.counterparty, row.proposed, row.reason]),
    ...rows.some(row => row.clauseUnconfirmed) ? [[unconfirmedNote]] : [],
    [], ...signatures(header).map(line => [line]),
  ] }, ...own]);
}
