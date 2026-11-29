import { describe, expect, it } from "vitest";
import { ViewerBlock, ViewerDocument } from "./viewer-document.ts";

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

  it.each([[262144, true], [262145, false]])("checks the hex byte count %i", (count, success) => {
    expect(ViewerBlock.safeParse({ kind: "hex", offset: 0, bytes: Array(count).fill(255), labels: [] }).success).toBe(success);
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
