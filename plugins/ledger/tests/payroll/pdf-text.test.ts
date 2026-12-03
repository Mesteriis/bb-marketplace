import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { test } from "node:test";
import { pdfLines, PdfTextError } from "../../src/adapters/bb/payroll/pdf-text.ts";
import { compressedBombPdf, encryptedPdf } from "./pdf-fixture.ts";

test("PDF под паролем: отдельный текст отказа, отказ постоянный", async () => {
  await assert.rejects(pdfLines(encryptedPdf()), (error: unknown) =>
    error instanceof PdfTextError && error.message === "PDF защищён паролем." && error.lasting);
});

test("не PDF: «Файл не читается как PDF.», отказ постоянный", async () => {
  await assert.rejects(pdfLines(new TextEncoder().encode("not a pdf")), (error: unknown) =>
    error instanceof PdfTextError && error.message === "Файл не читается как PDF." && error.lasting);
});

test("большой сжатый поток: разбор в отдельном потоке упирается в лимит и отказывает, сервер не блокируется", async () => {
  const pdf = compressedBombPdf(data => new Uint8Array(deflateSync(data)), 1_500_000);
  assert.ok(pdf.length < 1_000_000, `размер файла ${pdf.length}`);
  let ticks = 0;
  const timer = setInterval(() => ticks++, 10);
  try {
    await assert.rejects(pdfLines(pdf, { timeoutMs: 4000, resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8 } }),
      (error: unknown) => error instanceof PdfTextError && error.message === "PDF слишком велик или сложен для разбора." && !error.lasting);
  } finally {
    clearInterval(timer);
  }
  assert.ok(ticks >= 5, `главный поток успел отработать таймер ${ticks} раз`);
});
