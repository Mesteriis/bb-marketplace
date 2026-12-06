// The lines of a contract file on the plugin's server: a PDF through the payroll's PDF reader (a separate process, one at a
// time, bounded), a DOCX through the bounded ZIP reader and a reading of `word/document.xml` without dependencies —
// paragraphs, runs, tabs and breaks; the rest of the markup is dropped. Anything else is not a contract file here.
import { readZip } from "../accounts/zip-reader.ts";
import { pdfLines, PdfTextError } from "../payroll/pdf-text.ts";

/** `notices` — what the owner must know about the reading (tracked changes, footnotes); Ledger's own words. */
export type FileLines = { kind: "lines"; lines: string[]; notices?: string[] } | { kind: "unsupported"; reason: string } | { kind: "failed"; reason: string; lasting: boolean };

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };
const codePoint = (value: number) => Number.isInteger(value) && value >= 0 && value <= 0x10ffff && (value < 0xd800 || value > 0xdfff)
  ? String.fromCodePoint(value) : "\ufffd";
const decode = (value: string) => value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/giu, (_, name: string) => name.startsWith("#x") || name.startsWith("#X")
  ? codePoint(Number.parseInt(name.slice(2), 16)) : name.startsWith("#") ? codePoint(Number(name.slice(1))) : entities[name.toLowerCase()]);

/** What does not count as the text of the document: the deleted and the moved-away text (tracked changes read as
 * accepted), the fallback copy of a drawing (its text box is in the choice), runs hidden by `w:vanish`. */
function visible(xml: string) {
  return xml
    .replace(/<w:moveFrom(?:\s[^>]*)?>[\s\S]*?<\/w:moveFrom>/gu, "")
    .replace(/<w:del(?:\s[^>]*)?>[\s\S]*?<\/w:del>/gu, "")
    .replace(/<mc:Fallback(?:\s[^>]*)?>[\s\S]*?<\/mc:Fallback>/gu, "")
    .replace(/<w:r(?:\s[^>]*)?>(?:(?!<\/w:r>)[\s\S])*?<w:vanish(?:\s+w:val="(?:true|1|on)")?\s*\/>[\s\S]*?<\/w:r>/gu, "");
}

/** The text of one paragraph (without what its text boxes hold). */
function paragraphText(xml: string) {
  let line = "";
  for (const token of xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>/gu)) {
    if (token[1] !== undefined) line += decode(token[1]);
    else if (token[0].startsWith("<w:tab")) line += "\t";
    else line += "\n";
  }
  return line.split("\n");
}

/** The paragraphs of a WordprocessingML part as lines; a text box inside a paragraph is read after it, its own lines. */
export function docxLines(document: string): string[] {
  const boxes: string[] = [];
  // Text boxes first: their paragraphs would end the outer paragraph's match early.
  const flat = visible(document).replace(/<w:txbxContent(?:\s[^>]*)?>([\s\S]*?)<\/w:txbxContent>/gu, (_, inner: string) => {
    boxes.push(inner);
    return `<ledger-box n="${boxes.length - 1}"/>`;
  });
  const lines: string[] = [];
  for (const paragraph of flat.matchAll(/<w:p[\s>][\s\S]*?<\/w:p>|<w:p\/>/gu)) {
    lines.push(...paragraphText(paragraph[0]));
    for (const box of paragraph[0].matchAll(/<ledger-box n="(\d+)"\/>/gu)) lines.push(...docxLines(`<w:body>${boxes[Number(box[1])]}</w:body>`));
  }
  return lines;
}

/** Footnotes and endnotes without the separators; headers and footers once each. */
function notes(entries: Map<string, Buffer>) {
  const read = (name: string) => entries.get(name)?.toString("utf8") ?? "";
  const footnotes = [read("word/footnotes.xml"), read("word/endnotes.xml")].flatMap(xml => [...xml.matchAll(/<w:(?:footnote|endnote)(\s[^>]*)?>([\s\S]*?)<\/w:(?:footnote|endnote)>/gu)]
    .filter(found => !/w:type="(?:separator|continuationSeparator|continuationNotice)"/u.test(found[1] ?? "")).flatMap(found => docxLines(found[2])))
    .filter(line => line.trim());
  const parts = [...entries.keys()].filter(name => /^word\/(?:header|footer)\d*\.xml$/u.test(name))
    .sort((a, b) => Number(a.includes("footer")) - Number(b.includes("footer")) || a.localeCompare(b));
  const margins = [...new Set(parts.flatMap(name => docxLines(read(name))).filter(line => line.trim()))];
  return { footnotes, margins };
}

const isPdf = (bytes: Uint8Array) => bytes.length > 4 && Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-";
const isZip = (bytes: Uint8Array) => bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

export async function fileLines(bytes: Uint8Array): Promise<FileLines> {
  if (isPdf(bytes)) {
    try {
      return { kind: "lines", lines: await pdfLines(bytes) };
    } catch (error) {
      if (error instanceof PdfTextError) return { kind: "failed", reason: error.message, lasting: error.lasting };
      throw error;
    }
  }
  if (isZip(bytes)) {
    let entries: Map<string, Buffer>;
    try {
      entries = readZip(bytes, { maxEntries: 5000, maxEntryBytes: 32 * 1024 * 1024, maxTotalBytes: 96 * 1024 * 1024 });
    } catch {
      return { kind: "failed", reason: "Файл DOCX повреждён или слишком велик после распаковки.", lasting: true };
    }
    const document = entries.get("word/document.xml");
    if (!document) return { kind: "unsupported", reason: "Архив не является документом DOCX." };
    const xml = document.toString("utf8");
    const { footnotes, margins } = notes(entries);
    const notices = [
      ...(/<w:(?:ins|del|moveFrom|moveTo)[\s>]/u.test(xml) ? ["В DOCX есть отслеживаемые правки: вставки и перемещения оценены как принятые, удалённый текст не оценивался."] : []),
      ...(footnotes.length || margins.length ? ["Сноски и колонтитулы DOCX прочитаны и добавлены в конец текста договора."] : []),
    ];
    return { kind: "lines", notices, lines: [...docxLines(xml), ...footnotes.length ? ["[Сноски]", ...footnotes] : [],
      ...margins.length ? ["[Колонтитулы]", ...margins] : []] };
  }
  return { kind: "unsupported", reason: "Оценка читает PDF с текстовым слоем и DOCX." };
}
