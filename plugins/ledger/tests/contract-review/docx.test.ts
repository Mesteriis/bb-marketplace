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
