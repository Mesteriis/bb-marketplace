// A minimal DOCX (WordprocessingML) for Ledger's drafts: paragraphs only — a title, headings, body text with line breaks
// kept as paragraphs. No styles part: emphasis and size are set on the run, so any editor opens it as written.
import { writeZip } from "./zip.ts";

export type DocxParagraph = { style: "title" | "heading" | "body"; text: string };

const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const packageRels = "http://schemas.openxmlformats.org/package/2006/relationships";
const officeDocument = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";

function xml(value: string) {
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\uD800-\uDFFF￾￿]/gu, "�")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
/** Half-points: title 16 pt, heading 13 pt, body 11 pt. */
const sizes = { title: 32, heading: 26, body: 22 } as const;

function paragraph(style: DocxParagraph["style"], line: string) {
  const bold = style === "body" ? "" : "<w:b/>";
  const spacing = style === "body" ? '<w:spacing w:after="80"/>' : '<w:spacing w:before="200" w:after="120"/>';
  return `<w:p><w:pPr>${spacing}</w:pPr><w:r><w:rPr>${bold}<w:sz w:val="${sizes[style]}"/></w:rPr><w:t xml:space="preserve">${xml(line)}</w:t></w:r></w:p>`;
}

export function writeDocx(paragraphs: readonly DocxParagraph[]): Buffer {
  const body = paragraphs.flatMap(row => row.text.replace(/\r\n?/gu, "\n").split("\n").map(line => paragraph(row.style, line))).join("");
  const document = `${declaration}<w:document xmlns:w="${word}"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>`
    + `<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const types = `${declaration}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
  const rels = `${declaration}<Relationships xmlns="${packageRels}"><Relationship Id="rId1" Type="${officeDocument}" Target="word/document.xml"/></Relationships>`;
  return writeZip([
    { path: "[Content_Types].xml", bytes: Buffer.from(types) },
    { path: "_rels/.rels", bytes: Buffer.from(rels) },
    { path: "word/document.xml", bytes: Buffer.from(document) },
  ]);
}
