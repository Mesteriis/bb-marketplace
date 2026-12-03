// Text of a PDF as lines, on the plugin server. pdf.js (unpdf's serverless build: no pdf.js worker, no network, no
// programs) never runs in the server's process: each PDF goes to a fresh child process, one at a time.
// - The child is this very module file (dist/server.js once built, with unpdf bundled), started with a flag; it needs
//   nothing from node_modules at run time.
// - Before pdf.js, the child inflates every Flate stream under a total budget: a decompression bomb is refused cheaply.
// - The parent measures the child's resident memory and kills it past the limit, and kills it on the timer: pdf.js
//   inflates outside the JS heap, so only a separate process and the parent's own watch bound it.
// - The child's output is discarded, so nothing from a PDF reaches the plugin log.
import { execFile, fork } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { ReconciliationError } from "../../../core/reconciliation/payment.ts";

/** `lasting`: the same file will fail again (not a PDF, password, too big); otherwise a limit, a crash or the clock. */
export class PdfTextError extends ReconciliationError {
  readonly lasting: boolean;
  constructor(message: string, lasting: boolean) {
    super(message);
    this.lasting = lasting;
  }
}

export type PdfTextOptions = {
  timeoutMs?: number;
  /** Total inflated size of the file's Flate streams allowed before pdf.js runs; Infinity turns the check off (tests). */
  inflateBudgetMb?: number;
  /** The child's resident memory past which the parent kills it. */
  rssLimitMb?: number;
};

export const pdfTimeoutMs = 20_000;
export const pdfMaxPages = 200;
export const pdfInflateBudgetMb = 256;
export const pdfRssLimitMb = 512;
const childFlag = "LEDGER_PDF_TEXT_CHILD";
const watchEveryMs = 100;

type Failure = "encrypted" | "unreadable" | "pages" | "bomb";
const failures: Record<Failure | "limit" | "unavailable", PdfTextError> = {
  encrypted: new PdfTextError("PDF защищён паролем.", true),
  unreadable: new PdfTextError("Файл не читается как PDF.", true),
  pages: new PdfTextError("В PDF слишком много страниц.", true),
  bomb: new PdfTextError("PDF слишком велик или сложен для разбора.", true),
  limit: new PdfTextError("PDF слишком велик или сложен для разбора.", false),
  unavailable: new PdfTextError("Чтение PDF на сервере сейчас недоступно.", false),
};

type Piece = [text: string, height: number, endsLine: boolean];
type Request = { pdf: string; maxPages: number; inflateBudget: number | null };
type Answer = { pages: Piece[][] } | { failed: Failure };

/** Inflates each Flate stream with what is left of the budget; false when the file would inflate beyond it. */
function withinInflateBudget(bytes: Buffer, budget: number) {
  const text = bytes.toString("latin1");
  const start = /stream\r?\n/g;
  let left = budget;
  for (let match = start.exec(text); match; match = start.exec(text)) {
    const before = text.lastIndexOf("<<", match.index);
    const dictionary = before < 0 ? "" : text.slice(before, match.index);
    if (!/\/FlateDecode/.test(dictionary) || !/>>\s*$/.test(dictionary)) continue;
    const begin = match.index + match[0].length;
    const length = /\/Length (\d+)(?! \d+ R)/.exec(dictionary);
    const end = length ? begin + Number(length[1]) : text.indexOf("endstream", begin);
    if (end <= begin) continue;
    try {
      left -= inflateSync(bytes.subarray(begin, end), { maxOutputLength: Math.max(1, left) }).length;
    } catch (error) {
      if (error instanceof RangeError || (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") return false;
      // Encrypted or damaged streams cannot be measured here; pdf.js decides, under the parent's watch.
    }
    if (left <= 0) return false;
    start.lastIndex = end;
  }
  return true;
}

async function answer({ pdf, maxPages, inflateBudget }: Request): Promise<Answer> {
  const bytes = Buffer.from(pdf, "base64");
  if (inflateBudget !== null && !withinInflateBudget(bytes, inflateBudget)) return { failed: "bomb" };
  let document;
  try {
    const { getDocumentProxy } = await import("unpdf");
    document = await getDocumentProxy(new Uint8Array(bytes), {
      disableFontFace: true, useSystemFonts: false, useWorkerFetch: false, enableXfa: false, verbosity: 0,
    });
  } catch (error) {
    return { failed: (error as { name?: string })?.name === "PasswordException" ? "encrypted" : "unreadable" };
  }
  try {
    if (document.numPages > maxPages) return { failed: "pages" };
    const pages: Piece[][] = [];
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      pages.push((content.items as { str?: unknown; transform: number[]; hasEOL?: boolean }[])
        .filter((item): item is { str: string; transform: number[]; hasEOL?: boolean } => typeof item.str === "string")
        .map(item => [item.str, item.transform[5], Boolean(item.hasEOL)]));
      page.cleanup();
    }
    return { pages };
  } catch {
    return { failed: "unreadable" };
  }
}

// The child: answer one request and leave.
if (process.env[childFlag] === "1" && process.send) {
  process.once("message", (request: Request) => {
    void answer(request).catch((): Answer => ({ failed: "unreadable" }))
      .then(result => process.send!(result, () => process.exit(0)));
  });
}

/** The child's resident memory in MiB: /proc where there is one, else `ps`; null when it cannot be read. */
async function residentMb(pid: number): Promise<number | null> {
  try {
    const status = await readFile(`/proc/${pid}/status`, "utf8");
    const match = /VmRSS:\s+(\d+) kB/.exec(status);
    if (match) return Number(match[1]) / 1024;
  } catch {}
  return new Promise(resolve => execFile("ps", ["-o", "rss=", "-p", String(pid)], { timeout: 2000 }, (error, stdout) => {
    const kb = Number(String(stdout).trim());
    resolve(error || !Number.isFinite(kb) || kb <= 0 ? null : kb / 1024);
  }));
}

function extract(bytes: Uint8Array, options: PdfTextOptions): Promise<Piece[][]> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof fork>;
    try {
      const module = fileURLToPath(import.meta.url);
      child = fork(module, [], {
        execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"],
        env: { [childFlag]: "1", ELECTRON_RUN_AS_NODE: "1", PATH: process.env.PATH ?? "" },
      });
    } catch {
      reject(failures.unavailable);
      return;
    }
    let settled = false;
    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watch);
      if (child.exitCode === null) child.kill("SIGKILL");
      outcome();
    };
    const timer = setTimeout(() => finish(() => reject(failures.limit)), options.timeoutMs ?? pdfTimeoutMs);
    const limit = options.rssLimitMb ?? pdfRssLimitMb;
    let measuring = false;
    const watch = setInterval(() => {
      if (measuring || child.pid === undefined) return;
      measuring = true;
      void residentMb(child.pid).then(size => {
        measuring = false;
        if (size !== null && size > limit) finish(() => reject(failures.limit));
      });
    }, watchEveryMs);
    child.once("message", (message: Answer) => finish(() =>
      "pages" in message ? resolve(message.pages) : reject(failures[message.failed] ?? failures.unreadable)));
    // A crash or an exit before the answer: a limit, not a property of the file.
    child.once("error", () => finish(() => reject(failures.limit)));
    child.once("exit", () => finish(() => reject(failures.limit)));
    const budget = options.inflateBudgetMb ?? pdfInflateBudgetMb;
    child.send({
      pdf: Buffer.from(bytes).toString("base64"), maxPages: pdfMaxPages,
      inflateBudget: Number.isFinite(budget) ? budget * 1024 * 1024 : null,
    } satisfies Request);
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

/** One PDF at a time: the next starts when the previous child has answered or been stopped. */
export function pdfLines(bytes: Uint8Array, options: PdfTextOptions = {}): Promise<string[]> {
  const run = queue.then(() => extract(bytes, options));
  queue = run.catch(() => undefined);
  return run.then(joinLines);
}
