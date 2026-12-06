// DOCX after review 1 of L1 (the reviewer's probe body): moved text once, hidden text out, a text box does not cut its
// paragraph, tracked changes read as accepted (and the owner is told so), footnotes and headers/footers read at the end
// (and the owner is told so), an entity out of range does not break the reading.
import assert from "node:assert/strict";
import { test } from "node:test";
import { docxLines, fileLines } from "../../src/adapters/bb/contract-review/text-source.ts";
import { writeZip } from "../../src/adapters/bb/export/zip.ts";

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const body = [
  '<w:p><w:r><w:t>1. Pago a 30 días.</w:t></w:r><w:del w:id="1" w:author="x"><w:r><w:delText>BORRADO a 90 días</w:delText></w:r></w:del><w:ins w:id="2" w:author="x"><w:r><w:t> INSERTADO</w:t></w:r></w:ins></w:p>',
  '<w:p><w:moveFrom w:id="3" w:author="x"><w:r><w:t>MOVIDO-ORIGEN cláusula penal</w:t></w:r></w:moveFrom></w:p>',
  '<w:p><w:moveTo w:id="4" w:author="x"><w:r><w:t>MOVIDO-ORIGEN cláusula penal</w:t></w:r></w:moveTo></w:p>',
  '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>TEXTO OCULTO</w:t></w:r></w:p>',
  '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Celda A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Celda B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
  '<w:p><w:r><w:t>Antes de la nota</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:t> DESPUÉS-NOTA</w:t></w:r></w:p>',
  '<w:p><w:r><w:t>PARRAFO-EXTERIOR-1 </w:t></w:r><w:r><w:pict><v:textbox><w:txbxContent><w:p><w:r><w:t>EN-CUADRO</w:t></w:r></w:p></w:txbxContent></v:textbox></w:pict></w:r><w:r><w:t> PARRAFO-EXTERIOR-2</w:t></w:r></w:p>',
  '<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><w:txbxContent><w:p><w:r><w:t>DOBLE-CUADRO</w:t></w:r></w:p></w:txbxContent></w:drawing></mc:Choice><mc:Fallback><w:pict><w:txbxContent><w:p><w:r><w:t>DOBLE-CUADRO</w:t></w:r></w:p></w:txbxContent></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>',
  '<w:p><w:r><w:t>&#1114112;fin</w:t></w:r></w:p>',
].join("");
const document = `<w:document ${W}><w:body>${body}</w:body></w:document>`;

test("перемещённый текст один раз, скрытый — нет, надпись не обрезает абзац, удалённый — нет, вставка — да", () => {
  const lines = docxLines(document);
  const text = lines.join("\n");
  assert.equal(text.split("MOVIDO-ORIGEN cláusula penal").length - 1, 1);
  assert.equal(text.includes("TEXTO OCULTO"), false);
  assert.equal(text.includes("BORRADO"), false);
  assert.ok(lines.includes("1. Pago a 30 días. INSERTADO"));
  assert.ok(lines.includes("PARRAFO-EXTERIOR-1  PARRAFO-EXTERIOR-2"), JSON.stringify(lines));
  assert.ok(lines.includes("EN-CUADRO"));
  assert.equal(text.split("DOBLE-CUADRO").length - 1, 1);
  assert.ok(lines.includes("�fin"));
});

test("сноски и колонтитулы прочитаны в конце текста; владельцу сказано о них и о правках", async () => {
  const zip = writeZip([
    { path: "[Content_Types].xml", bytes: Buffer.from("<Types/>") },
    { path: "word/document.xml", bytes: Buffer.from(document) },
    { path: "word/footnotes.xml", bytes: Buffer.from(`<w:footnotes ${W}><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:t>NOTA: penalización 50%</w:t></w:r></w:p></w:footnote></w:footnotes>`) },
    { path: "word/header1.xml", bytes: Buffer.from(`<w:hdr ${W}><w:p><w:r><w:t>CABECERA NIF B12345678</w:t></w:r></w:p></w:hdr>`) },
    { path: "word/footer1.xml", bytes: Buffer.from(`<w:ftr ${W}><w:p><w:r><w:t>PIE DE PAGINA</w:t></w:r></w:p></w:ftr>`) },
  ]);
  const result = await fileLines(zip);
  assert.equal(result.kind, "lines");
  if (result.kind !== "lines") return;
  assert.deepEqual(result.lines.slice(-5), ["[Сноски]", "NOTA: penalización 50%", "[Колонтитулы]", "CABECERA NIF B12345678", "PIE DE PAGINA"]);
  assert.deepEqual(result.notices, [
    "В DOCX есть отслеживаемые правки: вставки и перемещения оценены как принятые, удалённый текст не оценивался.",
    "Сноски и колонтитулы DOCX прочитаны и добавлены в конец текста договора.",
  ]);
});

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const docx = (inner: string) => writeZip([{ path: "[Content_Types].xml", bytes: Buffer.from("<Types/>") },
  { path: "word/document.xml", bytes: Buffer.from(`<w:document ${W}><w:body>${inner}</w:body></w:document>`) }]);

test("проверка 2: самозакрытые пометки <w:del/> и <w:moveFrom/> в свойствах абзаца не вырезают текст (литералы зонда)", async () => {
  const mark = `<w:p><w:pPr><w:rPr><w:del w:id="1" w:author="A" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr><w:r><w:t>PARRAFO-1 con marca de borrado del salto.</w:t></w:r></w:p>`;
  const body = [mark, p("PARRAFO-2 vigente: el precio es de 900 euros."), p("PARRAFO-3 vigente: penalización de seis meses."),
    `<w:p><w:r><w:t>PARRAFO-4 </w:t></w:r><w:del w:id="2" w:author="A"><w:r><w:delText>borrado</w:delText></w:r></w:del><w:r><w:t> fin.</w:t></w:r></w:p>`, p("PARRAFO-5 final.")].join("");
  const read = await fileLines(docx(body));
  assert.deepEqual(read.kind === "lines" && read.lines, ["PARRAFO-1 con marca de borrado del salto.", "PARRAFO-2 vigente: el precio es de 900 euros.",
    "PARRAFO-3 vigente: penalización de seis meses.", "PARRAFO-4  fin.", "PARRAFO-5 final."]);
  const moved = `<w:p><w:pPr><w:rPr><w:moveFrom w:id="3" w:author="A" w:date="2026-01-01T00:00:00Z"/></w:rPr></w:pPr><w:r><w:t>M-1 párrafo.</w:t></w:r></w:p>` + p("M-2 vigente.") +
    `<w:moveFrom w:id="4" w:author="A"><w:p><w:r><w:t>M-3 movido.</w:t></w:r></w:p></w:moveFrom>` + p("M-4 vigente.");
  const movedRead = await fileLines(docx(moved));
  assert.deepEqual(movedRead.kind === "lines" && movedRead.lines, ["M-1 párrafo.", "M-2 vigente.", "M-4 vigente."]);
  const styleHidden = `<w:p><w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr><w:r><w:t>V-1 párrafo con marca oculta solo en el salto.</w:t></w:r></w:p>` + p("V-2 vigente.") +
    `<w:p><w:r><w:rPr><w:vanish w:val="false"/></w:rPr><w:t>V-3 visible con val=false.</w:t></w:r></w:p>` + `<w:p><w:r><w:rPr><w:specVanish/></w:rPr><w:t>V-4 specVanish.</w:t></w:r></w:p>`;
  const hidden = await fileLines(docx(styleHidden));
  assert.deepEqual(hidden.kind === "lines" && hidden.lines, ["V-1 párrafo con marca oculta solo en el salto.", "V-2 vigente.", "V-3 visible con val=false.", ""]);
});

test("проверка 2: неуверенный разбор — честный статус, а не молчаливая потеря", async () => {
  for (const broken of ["<w:p><w:r><w:t>Abierto sin cerrar</w:r></w:p>", "<w:p><w:r><w:t>x</w:t></w:r></w:q>", "<w:p><w:r><w:t>a < b</w:t></w:r></w:p>"]) {
    const read = await fileLines(docx(broken));
    assert.deepEqual(read, { kind: "failed", reason: "Не удалось надёжно прочитать DOCX: сохраните договор как PDF и приложите снова.", lasting: true }, broken);
  }
});

/** A deterministic generator of WordprocessingML bodies and the text a reader must get from each. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
}
const words = ["precio", "900", "euros", "plazo", "30", "días", "penalización", "cláusula", "IVA", "21 %", "Ley", "37/1992", "&", "<x>", "señor"];
const escape = (text: string) => text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");

test("проверка 2: свойство — без правок текст равен эталону; с правками принятые вставки есть, удалений нет, остальное цело до знака", async () => {
  const next = random(20261206);
  const pick = <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)];
  const markers = ['<w:b/>', '<w:i/>', '<w:del w:id="9" w:author="A" w:date="2026-01-01T00:00:00Z"/>', '<w:ins w:id="8" w:author="A"/>',
    '<w:moveFrom w:id="7" w:author="A"/>', '<w:moveTo w:id="6" w:author="A"/>', '<w:lang w:val="es-ES"/>'];
  for (let round = 0; round < 300; round++) {
    const tracked = next() < 0.6;
    const expected: string[] = [];
    const xml: string[] = [];
    for (let paragraph = 0; paragraph < 1 + Math.floor(next() * 6); paragraph++) {
      let line = "";
      const runs: string[] = [];
      for (let run = 0; run < 1 + Math.floor(next() * 4); run++) {
        const text = `${pick(words)} ${pick(words)}`;
        const properties = next() < 0.5 ? `<w:rPr>${pick(markers)}${pick(markers)}</w:rPr>` : "";
        const plain = `<w:r>${properties}<w:t xml:space="preserve">${escape(text)}</w:t></w:r>`;
        const change = tracked ? Math.floor(next() * 5) : 0;
        if (change === 1) { runs.push(`<w:ins w:id="${run}" w:author="A">${plain}</w:ins>`); line += text; }
        else if (change === 2) runs.push(`<w:del w:id="${run}" w:author="A"><w:r><w:delText>${escape(text)}</w:delText></w:r></w:del>`);
        else if (change === 3) runs.push(`<w:moveFrom w:id="${run}" w:author="A">${plain}</w:moveFrom>`);
        else if (change === 4) { runs.push(`<w:moveTo w:id="${run}" w:author="A">${plain}</w:moveTo>`); line += text; }
        else { runs.push(plain); line += text; }
      }
      const mark = next() < 0.4 ? `<w:pPr><w:rPr>${pick(markers)}</w:rPr></w:pPr>` : "";
      xml.push(`<w:p>${mark}${runs.join("")}</w:p>`);
      expected.push(line);
    }
    assert.deepEqual(docxLines(`<w:document ${W}><w:body>${xml.join("")}</w:body></w:document>`), expected, `round ${round}`);
  }
});

const M = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
const docx3 = (inner: string) => writeZip([
  { path: "[Content_Types].xml", bytes: Buffer.from("<Types/>") },
  { path: "word/document.xml", bytes: Buffer.from(`<w:document ${W} ${M}><w:body>${inner}</w:body></w:document>`) },
]);
const run3 = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

test("проверка 3: мягкий перенос не виден, неразрывный дефис — видимый «‑», табуляция и пробелы целы (литерал зонда)", async () => {
  const inner = `<w:p>${run3("contra")}<w:r><w:softHyphen/></w:r>${run3("parte ")}${run3("e")}<w:r><w:noBreakHyphen/></w:r>${run3("mail ")}`
    + `<w:r><w:sym w:font="Symbol" w:char="F0B7"/></w:r>${run3(" punto")}<w:r><w:tab/></w:r><w:r><w:t>  dos espacios</w:t></w:r></w:p>`;
  assert.deepEqual(await fileLines(docx3(inner)), { kind: "lines", notices: [], lines: ["contraparte e‑mail  punto\t  dos espacios"] });
});

test("проверка 3: формула Office Math читается текстом; формула со структурой — сказано владельцу", async () => {
  const plain = `<w:p>${run3("Penalización = ")}<m:oMath><m:r><m:t>0,5 % × días × importe</m:t></m:r></m:oMath>${run3(" por retraso.")}</w:p>`;
  assert.deepEqual(await fileLines(docx3(plain)), { kind: "lines", notices: [], lines: ["Penalización = 0,5 % × días × importe por retraso."] });
  const fraction = `<w:p>${run3("Índice = ")}<m:oMathPara><m:oMath><m:f><m:num><m:r><m:t>IPC</m:t></m:r></m:num><m:den><m:r><m:t>100</m:t></m:r></m:den></m:f></m:oMath></m:oMathPara></w:p>`;
  const read = await fileLines(docx3(fraction));
  assert.equal(read.kind, "lines");
  if (read.kind !== "lines") return;
  assert.deepEqual(read.lines, ["Índice = IPC 100"]);
  assert.deepEqual(read.notices, ["В договоре есть формулы с дробями, степенями или корнями: их текст прочитан без структуры — сверьте формулы с файлом."]);
});

test("проверка 3: глубокая вложенность (200 000 уровней) — честный статус «сохраните как PDF», не падение", async () => {
  const depth = 200_000;
  const inner = "<w:sdt><w:sdtContent>".repeat(depth) + `<w:p>${run3("hondo")}</w:p>` + "</w:sdtContent></w:sdt>".repeat(depth);
  assert.deepEqual(await fileLines(docx3(inner)), { kind: "failed", reason: "Не удалось надёжно прочитать DOCX: сохраните договор как PDF и приложите снова.", lasting: true });
  // A usual depth (tables in tables, content controls) still reads.
  const nested = "<w:sdt><w:sdtContent>".repeat(40) + `<w:p>${run3("normal")}</w:p>` + "</w:sdtContent></w:sdt>".repeat(40);
  assert.deepEqual(await fileLines(docx3(nested)), { kind: "lines", notices: [], lines: ["normal"] });
});
