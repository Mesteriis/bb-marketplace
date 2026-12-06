// The lines of a contract file on the plugin's server: a PDF through the payroll's PDF reader (a separate process, one at a
// time, bounded), a DOCX through the bounded ZIP reader and an XML tree of `word/document.xml` (docx-xml.ts) — a
// document it cannot read reliably is said so («сохраните как PDF»), never read in part. Anything else is not a contract file.
import { readZip } from "../accounts/zip-reader.ts";
import { pdfPages, PdfTextError } from "../payroll/pdf-text.ts";
import { blockLines, DocxReadError, hasStructuredMath, hasTrackedChanges, noteLines, parseXml } from "./docx-xml.ts";

/** `notices` — what the owner must know about the reading (tracked changes, footnotes); Ledger's own words.
 * `pageStarts` — for a PDF, the lines that start its pages 2, 3… */
export type FileLines = { kind: "lines"; lines: string[]; notices?: string[]; pageStarts?: number[] } | { kind: "unsupported"; reason: string } | { kind: "failed"; reason: string; lasting: boolean };

/** The paragraphs of a WordprocessingML part as lines, read as a tree (see docx-xml.ts). */
export function docxLines(document: string): string[] {
  return blockLines(parseXml(document));
}

/** Footnotes and endnotes without the separators; headers and footers once each. */
function notes(entries: Map<string, Buffer>) {
  const read = (name: string) => entries.get(name)?.toString("utf8") ?? "";
  const footnotes = ["word/footnotes.xml", "word/endnotes.xml"].filter(name => entries.has(name)).flatMap(name => noteLines(parseXml(read(name))))
    .filter(line => line.trim());
  const parts = [...entries.keys()].filter(name => /^word\/(?:header|footer)\d*\.xml$/u.test(name))
    .sort((a, b) => Number(a.includes("footer")) - Number(b.includes("footer")) || a.localeCompare(b));
  const margins = [...new Set(parts.flatMap(name => docxLines(read(name))).filter(line => line.trim()))];
  return { footnotes, margins };
}

export const unreliableDocx = "Не удалось надёжно прочитать DOCX: сохраните договор как PDF и приложите снова.";

const isPdf = (bytes: Uint8Array) => bytes.length > 4 && Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-";
const isZip = (bytes: Uint8Array) => bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

export async function fileLines(bytes: Uint8Array): Promise<FileLines> {
  if (isPdf(bytes)) {
    try {
      const pages = await pdfPages(bytes);
      const pageStarts = pages.slice(0, -1).reduce<number[]>((starts, page) => [...starts, (starts.at(-1) ?? 0) + page.length], []);
      return { kind: "lines", lines: pages.flat(), pageStarts };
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
    try {
      const tree = parseXml(document.toString("utf8"));
      const { footnotes, margins } = notes(entries);
      const notices = [
        ...(hasTrackedChanges(tree) ? ["В DOCX есть отслеживаемые правки: вставки и перемещения оценены как принятые, удалённый текст не оценивался."] : []),
        ...(footnotes.length || margins.length ? ["Сноски и колонтитулы DOCX прочитаны и добавлены в конец текста договора."] : []),
        ...(hasStructuredMath(tree) ? ["В договоре есть формулы с дробями, степенями или корнями: их текст прочитан без структуры — сверьте формулы с файлом."] : []),
      ];
      return { kind: "lines", notices, lines: [...blockLines(tree), ...footnotes.length ? ["[Сноски]", ...footnotes] : [],
        ...margins.length ? ["[Колонтитулы]", ...margins] : []] };
    } catch (error) {
      if (error instanceof DocxReadError) return { kind: "failed", reason: unreliableDocx, lasting: true };
      throw error;
    }
  }
  return { kind: "unsupported", reason: "Оценка читает PDF с текстовым слоем и DOCX." };
}
