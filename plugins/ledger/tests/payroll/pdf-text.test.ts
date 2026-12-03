import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createDeflate, deflateSync } from "node:zlib";
import { test } from "node:test";
import { pdfLines, PdfTextError } from "../../src/adapters/bb/payroll/pdf-text.ts";
import { compressedBombPdf, encryptedPdf, pdfWithStream } from "./pdf-fixture.ts";

test("PDF под паролем: отдельный текст отказа, отказ постоянный", async () => {
  await assert.rejects(pdfLines(encryptedPdf()), (error: unknown) =>
    error instanceof PdfTextError && error.message === "PDF защищён паролем." && error.lasting);
});

test("не PDF: «Файл не читается как PDF.», отказ постоянный", async () => {
  await assert.rejects(pdfLines(new TextEncoder().encode("not a pdf")), (error: unknown) =>
    error instanceof PdfTextError && error.message === "Файл не читается как PDF." && error.lasting);
});

test("большой сжатый поток операторов: отказ по лимиту, сервер не блокируется", async () => {
  const pdf = compressedBombPdf(data => new Uint8Array(deflateSync(data)), 1_500_000);
  assert.ok(pdf.length < 1_000_000, `размер файла ${pdf.length}`);
  let ticks = 0;
  const timer = setInterval(() => ticks++, 10);
  try {
    await assert.rejects(pdfLines(pdf, { timeoutMs: 8000 }),
      (error: unknown) => error instanceof PdfTextError && error.message === "PDF слишком велик или сложен для разбора.");
  } finally {
    clearInterval(timer);
  }
  assert.ok(ticks >= 5, `главный поток успел отработать таймер ${ticks} раз`);
});

/** Deflated zeros, compressed chunk by chunk so the test itself never holds the inflated size. */
async function zerosDeflated(megabytes: number) {
  const deflate = createDeflate({ level: 9 });
  const parts: Buffer[] = [];
  deflate.on("data", (part: Buffer) => parts.push(part));
  const done = new Promise(resolve => deflate.on("end", resolve));
  const chunk = Buffer.alloc(1024 * 1024);
  for (let index = 0; index < megabytes; index++) {
    if (!deflate.write(chunk)) await new Promise(resolve => deflate.once("drain", resolve));
  }
  deflate.end();
  await done;
  return new Uint8Array(Buffer.concat(parts));
}

test("бомба из сырых сжатых байтов: предварительная проверка распаковки отказывает, память хоста не растёт", async () => {
  const pdf = pdfWithStream(await zerosDeflated(1024));
  assert.ok(pdf.length < 2_000_000, `размер файла ${pdf.length}`);
  const before = process.memoryUsage.rss();
  await assert.rejects(pdfLines(pdf), (error: unknown) =>
    error instanceof PdfTextError && error.message === "PDF слишком велик или сложен для разбора.");
  const grown = (process.memoryUsage.rss() - before) / 1024 / 1024;
  assert.ok(grown < 100, `память хоста выросла на ${Math.round(grown)} МБ`);
});

test("бомба из сырых сжатых байтов без предпроверки: родитель убивает разборщик по памяти, отказ постоянный", async () => {
  const pdf = pdfWithStream(await zerosDeflated(1024));
  const before = process.memoryUsage.rss();
  const started = Date.now();
  await assert.rejects(pdfLines(pdf, { inflateBudgetMb: Infinity, rssLimitMb: 300, timeoutMs: 60_000 }), (error: unknown) =>
    error instanceof PdfTextError && error.message === "PDF слишком велик или сложен для разбора." && error.lasting);
  assert.ok(Date.now() - started < 30_000, `отказ через ${Date.now() - started} мс, а не по таймауту`);
  const grown = (process.memoryUsage.rss() - before) / 1024 / 1024;
  assert.ok(grown < 100, `память хоста выросла на ${Math.round(grown)} МБ`);
});

test("таймаут — временный отказ", async () => {
  await assert.rejects(pdfLines(compressedBombPdf(data => new Uint8Array(deflateSync(data)), 1000), { timeoutMs: 1 }), (error: unknown) =>
    error instanceof PdfTextError && error.message === "PDF слишком велик или сложен для разбора." && !error.lasting);
});

test("сирота: родитель убит во время разбора — разборщик умирает сам", { timeout: 60_000 }, async () => {
  const parent = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", fileURLToPath(new URL("./orphan-parent.ts", import.meta.url))],
    { stdio: ["ignore", "pipe", "ignore"] });
  const pid = await new Promise<number>((resolve, reject) => {
    parent.stdout.once("data", data => resolve(Number(String(data).trim())));
    parent.once("exit", () => reject(new Error("родитель вышел раньше")));
  });
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    await delay(800);
    assert.equal(alive(), true, "разборщик должен работать до смерти родителя");
    parent.kill("SIGKILL");
    const deadline = Date.now() + 3000;
    while (alive() && Date.now() < deadline) await delay(100);
    assert.equal(alive(), false, "разборщик пережил родителя");
  } finally {
    if (alive()) process.kill(pid, "SIGKILL");
    parent.kill("SIGKILL");
  }
});

test("разборщик не запустился (нет SDK рядом): отдельный временный отказ", async () => {
  await assert.rejects(pdfLines(compressedBombPdf(data => new Uint8Array(deflateSync(data)), 10),
    { childModule: fileURLToPath(new URL("./broken-child.mjs", import.meta.url)) }), (error: unknown) =>
    error instanceof PdfTextError && error.message === "Чтение PDF на сервере сейчас недоступно." && !error.lasting);
});
