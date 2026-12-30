// P31-01, проверка (1): отпечаток публичного ключа — SHA-256 над 32 байтами ключа, hex в нижнем регистре.
// Ожидаемые значения — литералы, посчитанные независимо (`shasum -a 256` над байтами ключа).
import { describe, expect, it } from "vitest";
import { createFakeNodeCrypto } from "../../../tests/support/fake-node-crypto.ts";
import { fingerprintOf } from "./fingerprint.ts";

const crypto = createFakeNodeCrypto();

describe("fingerprintOf", () => {
  it("вектор RFC 8032 (тест 1): ключ d75a98…511a → отпечаток 21fe31df…21b9", () => {
    expect(fingerprintOf(crypto, "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")).toBe(
      "21fe31dfa154a261626bf854046fd2271b7bed4b6abe45aa58877ef47f9721b9",
    );
  });

  it("32 нулевых байта → 66687aad…2925", () => {
    expect(fingerprintOf(crypto, "0".repeat(64))).toBe("66687aadf862bd776c8fc18b8e9f8e20089714856ee233b3902a591d0d5f2925");
  });

  it("негатив: не 64 hex-знака в нижнем регистре → null", () => {
    expect(fingerprintOf(crypto, "d75a98")).toBeNull();
    expect(fingerprintOf(crypto, "0".repeat(63))).toBeNull();
    expect(fingerprintOf(crypto, "0".repeat(65))).toBeNull();
    expect(fingerprintOf(crypto, "D75A980182B10AB7D54BFED3C964073A0EE172F3DAA62325AF021A68F707511A")).toBeNull();
    expect(fingerprintOf(crypto, "g".repeat(64))).toBeNull();
    expect(fingerprintOf(crypto, "")).toBeNull();
  });
});
