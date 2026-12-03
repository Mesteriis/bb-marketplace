// Text of a PDF as lines, on the plugin server: unpdf's serverless pdf.js build, no worker, no network, no programs.
import { getDocumentProxy } from "unpdf";
import { ReconciliationError } from "../../../core/reconciliation/payment.ts";

type Item = { str: string; transform: number[]; hasEOL?: boolean };
const maxPages = 200;

/**
 * Lines in content order, the way a bank's table reads cell by cell: a new line starts when the text moves to another
 * height or the previous piece ended its line; pieces on one line are joined with a space.
 */
export async function pdfLines(bytes: Uint8Array): Promise<string[]> {
  let document;
  try {
    document = await getDocumentProxy(new Uint8Array(bytes), { disableFontFace: true, useSystemFonts: false, useWorkerFetch: false, verbosity: 0 });
  } catch {
    throw new ReconciliationError("Файл не читается как PDF.");
  }
  try {
    if (document.numPages > maxPages) throw new ReconciliationError("В PDF слишком много страниц.");
    const lines: string[] = [];
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      let line = "";
      let y: number | undefined;
      let ended = false;
      const flush = () => {
        const text = line.replace(/\s+/gu, " ").trim();
        if (text) lines.push(text);
        line = "";
      };
      for (const item of content.items as Item[]) {
        if (!("str" in item)) continue;
        const height = item.transform[5];
        if (ended || (y !== undefined && Math.abs(height - y) > 1 && item.str.trim())) flush();
        if (item.str.trim() || line) {
          line += line && !/\s$/u.test(line) && !/^\s/u.test(item.str) ? " " + item.str : item.str;
          if (item.str.trim()) y = height;
        }
        ended = Boolean(item.hasEOL);
      }
      flush();
      page.cleanup();
    }
    return lines;
  } finally {
    await document.loadingTask.destroy();
  }
}
