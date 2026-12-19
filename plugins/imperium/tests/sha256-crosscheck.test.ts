// S-1: собственный SHA-256 журнала сверяется с эталоном платформы (node:crypto). Здесь, а не в src/core: в ядре node:* запрещён.
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/core/storage/hash-chain.ts";

const reference = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");

describe("sha256Hex против node:crypto", () => {
  it.each([
    ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
    ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
    ["abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"],
  ])("эталонный вектор FIPS 180-4 %#: литерал, свой код и node:crypto совпадают", (input, hex) => {
    expect(sha256Hex(input)).toBe(hex);
    expect(reference(input)).toBe(hex);
  });

  it("границы дополнения: длины 0…200 из «a»", () => {
    for (let n = 0; n <= 200; n++) expect(sha256Hex("a".repeat(n))).toBe(reference("a".repeat(n)));
  });

  it("миллион «a» (вектор FIPS) = cdc76e5c…0ecd0", () => {
    expect(sha256Hex("a".repeat(1_000_000))).toBe("cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
  });

  it("2000 псевдослучайных строк: латиница, кириллица, CJK, суррогатные пары, одиночные суррогаты", () => {
    let seed = 123456789; // детерминированный генератор: серия воспроизводима
    const next = (): number => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    const alphabets = ["abcXYZ 019{}\":,", "жзийклмнЖЗИЙ", "漢字かな", "😀🎉", "\ud800\udc00x\ud83d", "é\u0000\n"];
    for (let i = 0; i < 2000; i++) {
      const len = next() % 300;
      let text = "";
      for (let j = 0; j < len; j++) {
        const alpha = Array.from(alphabets[next() % alphabets.length]!);
        text += alpha[next() % alpha.length]!;
      }
      expect(sha256Hex(text)).toBe(reference(text));
    }
  });
});
