// Text of a PDF as lines, on the plugin server. pdf.js (unpdf's serverless build: no pdf.js worker, no network, no
// programs) never runs on the server's own thread: each PDF goes to a fresh `worker_threads` worker with heap limits
// and a timer that terminates it, one PDF at a time. The worker gets only the bytes and returns text pieces; its own
// output is drained, so nothing from a PDF reaches the plugin log.
// `resourceLimits` bounds the V8 heap, not buffer memory: the 5 MiB input cap, one worker at a time and the timer
// bound the rest.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Worker, type ResourceLimits } from "node:worker_threads";
import { ReconciliationError } from "../../../core/reconciliation/payment.ts";

/** `lasting`: the same file will fail again (not a PDF, password, too many pages); otherwise a limit or a crash. */
export class PdfTextError extends ReconciliationError {
  readonly lasting: boolean;
  constructor(message: string, lasting: boolean) {
    super(message);
    this.lasting = lasting;
  }
}

export type PdfTextOptions = { timeoutMs?: number; resourceLimits?: ResourceLimits };

export const pdfTimeoutMs = 20_000;
export const pdfMaxPages = 200;
export const pdfResourceLimits: ResourceLimits = { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 };

const unreadable = "Файл не читается как PDF.";
const failures = {
  encrypted: new PdfTextError("PDF защищён паролем.", true),
  unreadable: new PdfTextError(unreadable, true),
  pages: new PdfTextError("В PDF слишком много страниц.", true),
  limit: new PdfTextError("PDF слишком велик или сложен для разбора.", false),
};

/** CommonJS run with `eval: true`, so the one bundled dist/server.js carries it; unpdf comes from node_modules. */
const workerSource = String.raw`
"use strict";
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  let result;
  let document = null;
  try {
    const { getDocumentProxy } = await import(workerData.unpdf);
    document = await getDocumentProxy(new Uint8Array(workerData.bytes), {
      isEvalSupported: false, disableFontFace: true, useSystemFonts: false, useWorkerFetch: false,
      enableXfa: false, verbosity: 0,
    });
    if (document.numPages > workerData.maxPages) result = { failed: "pages" };
    else {
      const pages = [];
      for (let number = 1; number <= document.numPages; number++) {
        const page = await document.getPage(number);
        const content = await page.getTextContent();
        pages.push(content.items.filter(item => typeof item.str === "string")
          .map(item => [item.str, item.transform[5], Boolean(item.hasEOL)]));
        page.cleanup();
      }
      result = { pages };
    }
  } catch (error) {
    result = { failed: error && error.name === "PasswordException" ? "encrypted" : "unreadable" };
  }
  try {
    if (document) await document.loadingTask.destroy();
  } catch {}
  parentPort.postMessage(result);
})();
`;

let unpdfUrl: string | undefined;
const unpdf = () => unpdfUrl ??= pathToFileURL(createRequire(import.meta.url).resolve("unpdf")).href;

type Piece = [text: string, height: number, endsLine: boolean];

function extract(bytes: Uint8Array, options: PdfTextOptions): Promise<Piece[][]> {
  return new Promise((resolve, reject) => {
    const copy = new Uint8Array(bytes).buffer;
    const worker = new Worker(workerSource, {
      eval: true, stdout: true, stderr: true,
      workerData: { bytes: copy, unpdf: unpdf(), maxPages: pdfMaxPages },
      transferList: [copy],
      resourceLimits: options.resourceLimits ?? pdfResourceLimits,
    });
    worker.stdout.resume();
    worker.stderr.resume();
    let settled = false;
    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      outcome();
    };
    const timer = setTimeout(() => finish(() => reject(failures.limit)), options.timeoutMs ?? pdfTimeoutMs);
    worker.once("message", (message: { pages?: Piece[][]; failed?: keyof typeof failures }) => finish(() =>
      message.pages ? resolve(message.pages) : reject(failures[message.failed ?? "unreadable"] ?? failures.unreadable)));
    // Out of memory, a crash or an exit before the answer: a limit, not a property of the file.
    worker.once("error", () => finish(() => reject(failures.limit)));
    worker.once("exit", () => finish(() => reject(failures.limit)));
  });
}

/**
 * Lines in content order, the way a bank's table reads cell by cell: a new line starts when the text moves to another
 * height or the previous piece ended its line; pieces on one line are joined with a space.
 */
export function joinLines(pages: readonly (readonly Piece[])[]): string[] {
  const lines: string[] = [];
  for (const items of pages) {
    let line = "";
    let y: number | undefined;
    let ended = false;
    const flush = () => {
      const text = line.replace(/\s+/gu, " ").trim();
      if (text) lines.push(text);
      line = "";
    };
    for (const [text, height, endsLine] of items) {
      if (ended || (y !== undefined && Math.abs(height - y) > 1 && text.trim())) flush();
      if (text.trim() || line) {
        line += line && !/\s$/u.test(line) && !/^\s/u.test(text) ? " " + text : text;
        if (text.trim()) y = height;
      }
      ended = endsLine;
    }
    flush();
  }
  return lines;
}

let queue: Promise<unknown> = Promise.resolve();

/** One PDF at a time: the next starts when the previous worker has answered or been stopped. */
export function pdfLines(bytes: Uint8Array, options: PdfTextOptions = {}): Promise<string[]> {
  const run = queue.then(() => extract(bytes, options));
  queue = run.catch(() => undefined);
  return run.then(joinLines);
}
