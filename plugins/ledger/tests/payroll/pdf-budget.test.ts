import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { test } from "node:test";
import { withinDecodeBudget } from "../../src/adapters/bb/payroll/pdf-budget.ts";
import { pdfLines, PdfTextError } from "../../src/adapters/bb/payroll/pdf-text.ts";
import { hex, lzw, pdfWithStream } from "./pdf-fixture.ts";

const megabyte = 1024 * 1024;
const zeros = new Uint8Array(2 * megabyte);
const flate = (data: Uint8Array) => new Uint8Array(deflateSync(data));
const within = (pdf: Uint8Array) => withinDecodeBudget(Buffer.from(pdf), megabyte);

test("предпроверка: Flate с вложенным словарём DecodeParms мерится", () => {
  assert.equal(within(pdfWithStream(flate(zeros), "/Filter /FlateDecode /DecodeParms << /Columns 1 >>")), false);
  assert.equal(within(pdfWithStream(flate(zeros.subarray(0, 1000)), "/Filter /FlateDecode /DecodeParms << /Columns 1 >>")), true);
});

test("предпроверка: цепочка фильтров [/ASCIIHexDecode /FlateDecode] мерится", () => {
  assert.equal(within(pdfWithStream(hex(flate(zeros)), "/Filter [/ASCIIHexDecode /FlateDecode]")), false);
  assert.equal(within(pdfWithStream(hex(flate(zeros.subarray(0, 1000))), "/Filter [/ASCIIHexDecode /FlateDecode]")), true);
});

test("предпроверка: LZWDecode мерится; кодировщик теста читается pdf.js", async () => {
  assert.equal(within(pdfWithStream(lzw(zeros), "/Filter /LZWDecode")), false);
  assert.equal(within(pdfWithStream(lzw(zeros.subarray(0, 1000)), "/Filter /LZWDecode")), true);
  const page = new TextEncoder().encode("BT /F1 9 Tf 10 10 Td (lzw text) Tj ET\n");
  assert.deepEqual(await pdfLines(pdfWithStream(lzw(page), "/Filter /LZWDecode")), ["lzw text"]);
});

test("предпроверка: неизвестный фильтр отклоняется, картинки JPEG считаются по сжатому размеру", () => {
  assert.equal(within(pdfWithStream(new Uint8Array(10), "/Filter /SyntheticDecode")), false);
  assert.equal(within(pdfWithStream(new Uint8Array(1000), "/Filter /DCTDecode")), true);
});

test("предпроверка: длина потока отдельным объектом", () => {
  assert.equal(within(pdfWithStream(flate(zeros), "/Filter /FlateDecode", true)), false);
});

test("бомба с вложенным словарём: постоянный отказ предпроверкой, быстро", async () => {
  const bomb = pdfWithStream(flate(new Uint8Array(400 * megabyte)), "/Filter /FlateDecode /DecodeParms << /Columns 1 >>");
  const started = Date.now();
  await assert.rejects(pdfLines(bomb),
    (error: unknown) => error instanceof PdfTextError && error.message === "PDF слишком велик или сложен для разбора." && error.lasting);
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} мс`);
});

test("предпроверка: усечённый Flate-поток мерится по распакованной части, а не отклоняется", () => {
  const cut = flate(new TextEncoder().encode("BT /F1 9 Tf 10 10 Td (a) Tj ET\n".repeat(1000))).subarray(0, 200);
  assert.equal(within(pdfWithStream(cut)), true);
  const bigCut = flate(zeros);
  assert.equal(within(pdfWithStream(bigCut.subarray(0, bigCut.length - 10))), false);
});

test("предпроверка: не-Flate данные под /FlateDecode ничего не дают и не отклоняют файл", () => {
  assert.equal(within(pdfWithStream(new TextEncoder().encode("not deflate data at all"))), true);
});
