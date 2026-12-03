import assert from "node:assert/strict";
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

test("бомба из сырых сжатых байтов без предпроверки: родитель убивает разборщик по памяти", async () => {
  const pdf = pdfWithStream(await zerosDeflated(1024));
  const before = process.memoryUsage.rss();
  const started = Date.now();
  await assert.rejects(pdfLines(pdf, { inflateBudgetMb: Infinity, rssLimitMb: 300, timeoutMs: 60_000 }), (error: unknown) =>
    error instanceof PdfTextError && error.message === "PDF слишком велик или сложен для разбора." && !error.lasting);
  assert.ok(Date.now() - started < 30_000, `отказ через ${Date.now() - started} мс, а не по таймауту`);
  const grown = (process.memoryUsage.rss() - before) / 1024 / 1024;
  assert.ok(grown < 100, `память хоста выросла на ${Math.round(grown)} МБ`);
});
