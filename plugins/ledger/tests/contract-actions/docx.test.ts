// Ledger's DOCX writer (the packages of quick actions): paragraphs with a title and headings, read back by the reader of
// contracts; text that would break XML stays text.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readZip } from "../../src/adapters/bb/accounts/zip-reader.ts";
import { docxLines } from "../../src/adapters/bb/contract-review/text-source.ts";
import { writeDocx } from "../../src/adapters/bb/export/docx.ts";

test("DOCX: заголовок, разделы и абзацы читаются обратно читалкой договоров; < & > и переносы — текст", () => {
  const bytes = writeDocx([
    { style: "title", text: "Notice of Termination" },
    { style: "heading", text: "Перевод" },
    { style: "body", text: "Under clause 6.1 <a> & \"b\"\nsecond line" },
  ]);
  const files = readZip(bytes);
  assert.ok(files.has("[Content_Types].xml"));
  assert.ok(files.has("_rels/.rels"));
  const document = files.get("word/document.xml")!.toString("utf8");
  assert.deepEqual(docxLines(document), ["Notice of Termination", "Перевод", "Under clause 6.1 <a> & \"b\"", "second line"]);
  assert.match(document, /<w:b\/>/u);
  assert.match(files.get("[Content_Types].xml")!.toString("utf8"), /wordprocessingml\.document\.main\+xml/u);
});

test("DOCX: «&», «<», «>» и кавычки в тексте записаны как сущности XML (откат экранирования ловится)", () => {
  const document = readZip(writeDocx([{ style: "body", text: "Smith & Sons <Ltd> \"A\"" }])).get("word/document.xml")!.toString("utf8");
  assert.ok(document.includes("Smith &amp; Sons &lt;Ltd&gt; &quot;A&quot;"), document);
  assert.equal(document.includes("Smith & Sons"), false);
});
