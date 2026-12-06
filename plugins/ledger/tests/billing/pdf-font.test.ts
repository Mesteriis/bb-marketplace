// The printed forms' PDF (K1c): the text in an embedded subset of DejaVu Sans with ToUnicode — Cyrillic, Spanish and
// Catalan letters and the signs € º ª № print as written and copy back as written; a character the font has not is
// refused by name, never replaced. Text is read back with pdf.js (unpdf), as a reader would. Synthetic data.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { extractText, getDocumentProxy } from "unpdf";
import { prepareInvoicePdf, textPdf } from "../../src/adapters/bb/billing/pdf.ts";
import { layoutPdf, textWidth } from "../../src/adapters/bb/billing/layout-pdf.ts";
import type { PrintDocument } from "../../src/core/invoices/print-document.ts";

/** Lines of text as a printed document's section, one row each (small slice 2: the laid-out PDF). */
const documentPdf = (lines: readonly string[]) => layoutPdf({ language: "es", footer: "", blocks: [{ kind: "section", title: "", rows: lines.map(value => ({ value })) }] } satisfies PrintDocument);
/** The width of a section row's text: 9.5 pt. */
const pageTextWidth = (line: string) => textWidth(line, 9.5);
import { dejaVuSansBase64, dejaVuSansSha256 } from "../../src/adapters/bb/billing/dejavu-sans.ts";

async function read(pdf: Buffer) {
  const document = await getDocumentProxy(new Uint8Array(pdf));
  const { text } = await extractText(document, { mergePages: false });
  return (text as string[]).join("\n").split("\n").map(line => line.trimEnd());
}

test("шрифт в модуле — тот же файл DejaVu Sans 2.37, что лежит в assets", () => {
  const file = readFileSync(new URL("../../assets/fonts/DejaVuSans.ttf", import.meta.url));
  const sha = (value: Buffer) => createHash("sha256").update(value).digest("hex");
  assert.equal(sha(file), "7da195a74c55bef988d0d48f9508bd5d849425c1770dba5d7bfc6ce9ed848954");
  assert.equal(sha(Buffer.from(dejaVuSansBase64, "base64")), "7da195a74c55bef988d0d48f9508bd5d849425c1770dba5d7bfc6ce9ed848954");
  assert.equal(dejaVuSansSha256, "7da195a74c55bef988d0d48f9508bd5d849425c1770dba5d7bfc6ce9ed848954");
});

test("каждая группа знаков печатается и читается обратно как написана", async () => {
  const groups = [
    "Кириллица: Синтетический клиент, ООО «Ёлка», щёлк",
    "Español: á é í ó ú Á É Í Ó Ú ñ Ñ ü Ü ¿Qué? ¡Sí!",
    "Català: ç Ç l·l à è ò ï",
    "Signos: 1.000,00 € · 1.º · 1.ª · № 5 — «comillas»",
  ];
  assert.deepEqual(await read(documentPdf(groups)), groups);
});

test("знак, которого нет в шрифте, — отказ с названием знака, без замены", () => {
  assert.throws(() => documentPdf(["Cliente 漢字", "ok"]), {
    message: "В документе есть знаки, которые нельзя напечатать: «漢» (U+6F22), «字» (U+5B57).",
  });
});

test("старый генератор черновика: только ASCII — иначе отказ, а не «?» или искажённые байты", () => {
  assert.throws(() => textPdf(["Project: Проект"]), { message: "В документе есть знаки, которые нельзя напечатать: «П» (U+041F), «р» (U+0440), «о» (U+043E), «е» (U+0435), «к» (U+043A), «т» (U+0442)." });
  assert.match(textPdf(["Total: EUR 1.00"]).toString("latin1"), /\(Total: EUR 1\.00\) Tj/u);
  assert.equal(typeof prepareInvoicePdf, "function");
});

test("переносы по ширине страницы: ни одна строка не выходит за поля, слова не теряются", async () => {
  const long = `Destinatario: ${"Sociedad Limitada de Servicios Técnicos Integrales y Consultoría Avanzada ".repeat(4).trim()}`;
  const pdf = documentPdf([long]);
  const lines = (await read(pdf)).filter(Boolean);
  assert.ok(lines.length >= 3, String(lines.length));
  for (const line of lines) assert.ok(pageTextWidth(line) <= 507, `${pageTextWidth(line)}: ${line}`);
  assert.equal(lines.join(" ").replace(/\s+/gu, " "), long.replace(/\s+/gu, " "));
});

test("счёт с 30 строками и длинными названиями: меньше 300 КБ, одни и те же байты при повторе", async () => {
  const lines = ["FACTURA", "Número: DEAL/2026/1", "Destinatario: Общество с ограниченной ответственностью «Синтетические решения и консалтинг»"];
  for (let index = 1; index <= 30; index++) {
    lines.push(`- Servicios de consultoría técnica, línea ${index}: análisis, diseño e implantación — Этап ${index}`, `  Base imponible: ${index}00,00 EUR`);
  }
  const first = documentPdf(lines);
  const second = documentPdf(lines);
  assert.ok(first.length < 300 * 1024, String(first.length));
  assert.deepEqual(first, second);
  const text = await read(first);
  assert.ok(text.includes("Destinatario: Общество с ограниченной ответственностью «Синтетические решения и консалтинг»"));
  assert.ok(text.includes("Base imponible: 3000,00 EUR"));
});

test("ревью 33: перевод строки и табуляция в многострочном поле печатаются переносом; прочие управляющие знаки — отказ", async () => {
  // pdf.js reads runs of spaces as one: the tab's four spaces come back as a space.
  assert.deepEqual((await read(documentPdf(["Nota: primera línea\nsegunda\tlínea"]))).map(line => line.replace(/ +/gu, " ")), ["Nota: primera línea", "segunda línea"]);
  assert.throws(() => documentPdf(["Nota\u0007"]), { message: "В документе есть знаки, которые нельзя напечатать: «\u0007» (U+0007)." });
});
