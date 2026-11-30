import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import type { FileHandle } from "../../sdk/src/index.ts";
import { sourceViewer } from "../src/viewer.ts";

function handle(name: string, bytes: Uint8Array, reads: Array<[number, number]> = []): FileHandle {
  return {
    name, size: String(bytes.length), endpoint: "host:fixture", signal: new AbortController().signal,
    async read(offset, length) {
      const start = Number(offset);
      reads.push([start, length]);
      return bytes.subarray(start, start + length);
    },
  };
}

test("returns literal Rust source and closed-class UTF-16 spans", async () => {
  const bytes = await readFile(new URL("./fixtures/a.rs", import.meta.url));
  const doc = await sourceViewer.open(handle("a.rs", bytes));
  expect(doc.blocks).toEqual([{
    kind: "text", lang: "rust", firstLine: 1, lines: ['let s = "<script>"; // literal'],
    tokens: [
      { line: 0, from: 0, to: 3, class: "keyword" },
      { line: 0, from: 6, to: 7, class: "operator" },
      { line: 0, from: 8, to: 18, class: "string" },
      { line: 0, from: 18, to: 19, class: "punctuation" },
      { line: 0, from: 20, to: 30, class: "comment" },
    ],
  }]);
});

test("opens one block of a million-line file and numbers later windows", async () => {
  const bytes = Buffer.from("x\n".repeat(1_000_000));
  const reads: Array<[number, number]> = [];
  const doc = await sourceViewer.open(handle("many.rs", bytes, reads));
  expect(reads).toEqual([[0, 2048]]);
  expect(doc.blocks[0]).toMatchObject({ firstLine: 1, lang: "rust" });
  const next = await doc.window!(1, 1, handle("many.rs", bytes, reads));
  expect(next).toHaveLength(1);
  expect(next[0]).toMatchObject({ firstLine: 1025, lang: "rust" });
  expect(reads).toEqual([[0, 2048], [2048, 2048]]);
  const replay = await doc.window!(0, 1, handle("many.rs", bytes, reads));
  expect(replay).toEqual(doc.blocks);
});

test("keeps UTF-8 and CRLF intact across read boundaries", async () => {
  const text = "a".repeat(2047) + "🙂\r\nend";
  const bytes = Buffer.from(text);
  const doc = await sourceViewer.open(handle("a.rs", bytes));
  expect(doc.blocks[0]).toMatchObject({ firstLine: 1 });
  const next = await doc.window!(1, 1, handle("a.rs", bytes));
  expect(next[0]).toMatchObject({ firstLine: 1, lines: ["🙂", "end"] });
  await expect(doc.window!(2, 1, handle("a.rs", bytes))).resolves.toEqual([]);
});

test("uses a grammar for each advertised language", async () => {
  for (const [name, lang, text, token] of [
    [".rs", "rust", "let x = 0", "keyword"],
    ["a.ts", "typescript", "let x = 0", "keyword"],
    ["a.tsx", "tsx", "const x = <div/>", "keyword"],
    ["a.JS", "javascript", "const x = 0", "keyword"],
    ["a.py", "python", "# comment", "comment"],
    ["a.go", "go", "package main", "keyword"],
    ["a.md", "markdown", "# Heading", "punctuation"],
    ["a.json", "json", '{"x": 3}', "number"],
    ["a.toml", "toml", "# comment", "comment"],
    ["a.yaml", "yaml", "# comment", "comment"],
    ["a.sh", "bash", "# comment", "comment"],
  ]) {
    const doc = await sourceViewer.open(handle(name, Buffer.from(text)));
    expect(doc.blocks[0]).toMatchObject({ lang, lines: [text], tokens: expect.arrayContaining([
      expect.objectContaining({ class: token }),
    ]) });
  }
});
