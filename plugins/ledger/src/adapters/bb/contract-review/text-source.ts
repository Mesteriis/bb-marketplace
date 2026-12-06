// The lines of a contract file on the plugin's server: a PDF through the payroll's PDF reader (a separate process, one at a
// time, bounded), a DOCX through the bounded ZIP reader and a reading of `word/document.xml` without dependencies —
// paragraphs, runs, tabs and breaks; the rest of the markup is dropped. Anything else is not a contract file here.
import { readZip } from "../accounts/zip-reader.ts";
import { pdfLines, PdfTextError } from "../payroll/pdf-text.ts";

export type FileLines = { kind: "lines"; lines: string[] } | { kind: "unsupported"; reason: string } | { kind: "failed"; reason: string; lasting: boolean };

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };
const decode = (value: string) => value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/giu, (_, name: string) => name.startsWith("#x") || name.startsWith("#X")
  ? String.fromCodePoint(Number.parseInt(name.slice(2), 16)) : name.startsWith("#") ? String.fromCodePoint(Number(name.slice(1))) : entities[name.toLowerCase()]);

/** The paragraphs of a WordprocessingML body as lines. */
export function docxLines(document: string): string[] {
  const lines: string[] = [];
  for (const paragraph of document.matchAll(/<w:p[\s>][\s\S]*?<\/w:p>|<w:p\/>/gu)) {
    let line = "";
    for (const token of paragraph[0].matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>/gu)) {
      if (token[1] !== undefined) line += decode(token[1]);
      else if (token[0].startsWith("<w:tab")) line += "\t";
      else line += "\n";
    }
    lines.push(...line.split("\n"));
  }
  return lines;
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
    return { kind: "lines", lines: docxLines(document.toString("utf8")) };
  }
  return { kind: "unsupported", reason: "Оценка читает PDF с текстовым слоем и DOCX." };
}
