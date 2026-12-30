// P4-01b, проверка (1). Ожидания — литералы из RFC 8032 §7.1, не вывод кода.
import { afterEach, describe, expect, it, vi } from "vitest";
import { publicKey, randomHex, sign } from "./crypto.ts";

afterEach(() => vi.restoreAllMocks());

describe("Ed25519 по RFC 8032 §7.1, TEST 1", () => {
  const seed = "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60";
  it("открытый ключ и подпись пустого сообщения", () => {
    expect(publicKey(seed)).toBe("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
    expect(sign(seed, "")).toBe(
      "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
    );
  });
});

describe("случайные байты", () => {
  it("randomHex берёт байты у crypto.getRandomValues и пишет их по два знака", () => {
    const source = vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
      (array as unknown as Uint8Array).set([0, 1, 15, 16, 255]);
      return array;
    });
    expect(randomHex(5)).toBe("00010f10ff");
    expect(source).toHaveBeenCalledTimes(1);
  });
});
