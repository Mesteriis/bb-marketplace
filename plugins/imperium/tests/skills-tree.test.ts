// P6A-03, D468: отпечаток ядра против настоящего SHA-256 на границе байтов. `node:crypto` — только здесь, вне `src`.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { treeHash } from "../src/core/capabilities/skills/tree-hash.ts";
import { sha256Hex } from "../src/core/storage/hash-chain.ts";

const real = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");
const file = (path: string, data: string | Uint8Array) => ({ path, sha256: real(data) });

describe("отпечаток ядра и настоящий SHA-256", () => {
  it.each(["", "a".repeat(55), "a".repeat(56), "a".repeat(64), "я".repeat(28), "€".repeat(21) + "a", "🙂".repeat(16), "строка\r\nвторая\n"])(
    "текст %j хэшируется как его байты UTF-8", (text) => {
      expect(sha256Hex(text)).toBe(real(Buffer.from(text, "utf8")));
    });

  it("tree_hash — SHA-256 JSON пар [путь, sha256] в порядке путей", () => {
    const files = [file("scripts/запуск.sh", "echo"), file("SKILL.md", "# Навык 🙂\n")];
    const pairs = [["SKILL.md", real("# Навык 🙂\n")], ["scripts/запуск.sh", real("echo")]];
    expect(treeHash(files)).toBe(real(JSON.stringify(pairs)));
  });

  it("байт, перенесённый из одного файла в другой, меняет хэш", () => {
    expect(treeHash([file("a", "ab"), file("b", "c")])).not.toBe(treeHash([file("a", "a"), file("b", "bc")]));
  });

  it("перевод строк не нормализуется", () => {
    expect(treeHash([file("SKILL.md", "a\r\nb")])).not.toBe(treeHash([file("SKILL.md", "a\nb")]));
  });

  it("разные байты с одним декодированным текстом различаются, когда хэш считает адаптер по байтам", () => {
    const [x, y] = [Uint8Array.of(0xff), Uint8Array.of(0xfe)];
    expect(Buffer.from(x).toString("utf8")).toBe("\uFFFD");
    expect(Buffer.from(y).toString("utf8")).toBe("\uFFFD");
    expect(treeHash([file("bin", x)])).not.toBe(treeHash([file("bin", y)]));
  });
});
