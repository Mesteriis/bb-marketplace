import { describe, expect, it, test } from "vitest";
import { checkDocumentAgainstFile, ViewerBlock, ViewerDocument } from "./viewer-document.ts";

const message = { kind: "message", tone: "info", text: "<script>" };

describe("ViewerDocument", () => {
  it("accepts plain text with angle brackets, a byte range and no known total", () => {
    expect(ViewerDocument.parse({ docId: "doc", blocks: [{ ...message, range: { offset: 5, length: 8 } }] }))
      .toEqual({ docId: "doc", blocks: [{ kind: "message", tone: "info", text: "<script>", range: { offset: 5, length: 8 } }] });
  });

  it.each(["html", "svg", "script"])("rejects the extra %s field", (field) => {
    expect(ViewerBlock.safeParse({ ...message, [field]: "payload" }).success).toBe(false);
  });

  it.each([[500, true], [501, false]])("checks the block count %i", (count, success) => {
    expect(ViewerDocument.safeParse({ docId: "doc", blocks: Array(count).fill(message) }).success).toBe(success);
  });

  it("rejects a base64 block with 131073 decoded bytes", () => {
    expect(ViewerBlock.safeParse({ kind: "hex", offset: 0, bytes: "/".repeat(174764), labels: [] }).success).toBe(false);
  });

  it("limits non-hex blocks by UTF-8 bytes", () => {
    expect(ViewerBlock.safeParse({ ...message, text: "я".repeat(140000) }).success).toBe(false);
  });

  it.each([
    [{ line: 0, from: 0, to: 3, class: "keyword" }, true],
    [{ line: 0, from: 0, to: 3, class: "custom-style" }, false],
    [{ line: 0, from: 0, to: 4, class: "keyword" }, false],
    [{ line: 1, from: 0, to: 3, class: "keyword" }, false],
  ])("checks highlighting token %j", (token, success) => {
    expect(ViewerBlock.safeParse({ kind: "text", firstLine: 1, lines: ["let"], tokens: [token] }).success).toBe(success);
  });

  it.each([
    [{ kind: "table", columns: ["Name"], rows: [["Value"]] }, true],
    [{ kind: "tree", nodes: [{ depth: 0, label: "Root" }, { depth: 1, label: "Child" }] }, true],
    [{ kind: "fields", pairs: [{ name: "Type", value: "ELF" }] }, true],
    [{ kind: "fields", pairs: [{ name: "Type", value: "ELF", html: "<b>" }] }, false],
  ])("validates structured block %j", (block, success) => {
    expect(ViewerBlock.safeParse(block).success).toBe(success);
  });
});

it.each([
  [[{ line: 0, from: 1, to: 2, class: "keyword" }], false],
  [[{ line: 0, from: 0, to: 3, class: "keyword" }, { line: 0, from: 1, to: 4, class: "string" }], false],
  [[{ line: 0, from: 3, to: 4, class: "string" }, { line: 0, from: 1, to: 3, class: "keyword" }], true],
])("validates Unicode boundaries and overlap for %j", (tokens, success) => {
  expect(ViewerBlock.safeParse({ kind: "text", firstLine: 1, lines: ["A😀B"], tokens }).success).toBe(success);
});

it("rejects an empty source range", () => {
  expect(ViewerBlock.safeParse({ ...message, range: { offset: 8, length: 0 } }).success).toBe(false);
});

it.each([
  [{ offset: 1, length: 1, text: "Last byte" }, true],
  [{ offset: 0, length: 0, text: "Empty" }, false],
  [{ offset: 1, length: 2, text: "Outside" }, false],
])("validates hex labels relative to the block start %j", (label, success) => {
  expect(ViewerBlock.safeParse({ kind: "hex", offset: 8, bytes: "AP8=", labels: [label] }).success).toBe(success);
});

it("rejects a document block whose range extends past the file size", () => {
  expect(() => checkDocumentAgainstFile([{ kind: "message", tone: "info", text: "Outside", range: { offset: 8, length: 4 } }], 10))
    .toThrow("Viewer block range exceeds file size");
  expect(() => checkDocumentAgainstFile([{ kind: "message", tone: "info", text: "Inside", range: { offset: 8, length: 2 } }], 10))
    .not.toThrow();
});

it("rejects JSON arrays for hex bytes", () => {
  expect(ViewerBlock.safeParse({
    kind: "hex", offset: 8, bytes: [0, 255], labels: [],
  }).success).toBe(false);
});

test("titles and source ranges on tree nodes belong to the wire document", () => {
  const block = { kind: "tree", title: "Заголовок ELF", nodes: [{ depth: 0, label: "ELF", range: { offset: 1, length: 3 } }] };
  expect(ViewerBlock.parse(block)).toEqual({
    kind: "tree", title: "Заголовок ELF", nodes: [{ depth: 0, label: "ELF", range: { offset: 1, length: 3 } }],
  });
  expect(ViewerBlock.safeParse({ ...block, title: "a".repeat(121) }).success).toBe(false);
  expect(() => checkDocumentAgainstFile([ViewerBlock.parse(block)], "3")).toThrow("Viewer block range exceeds file size");
});
