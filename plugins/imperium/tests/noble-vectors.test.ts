// P3A-01c, проверка (10): @noble/hashes и @noble/curves дают векторы RFC. Ожидания — литералы из текстов RFC, не вывод пакетов.
import { ed25519 } from "@noble/curves/ed25519";
import { scrypt } from "@noble/hashes/scrypt";
import { sha512 } from "@noble/hashes/sha2";
import { describe, expect, it } from "vitest";

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
const fromHex = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "hex"));

describe("scrypt: RFC 7914 §12, первый вектор", () => {
  it('P = "", S = "", N = 16, r = 1, p = 1, dkLen = 64', () => {
    expect(hex(scrypt("", "", { N: 16, r: 1, p: 1, dkLen: 64 }))).toBe(
      "77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442" +
      "fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906",
    );
  });
});

describe("SHA-512: RFC 6234 §8.5, TEST1 и TEST2", () => {
  it.each([
    ["abc",
      "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f"],
    ["abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu",
      "8e959b75dae313da8cf4f72814fc143f8f7779c6eb9f7fa17299aeadb6889018501d289e4900f7e4331b99dec4b5433ac7d329eeb6dd26545e96e55b874be909"],
  ])("%s", (message, digest) => {
    expect(hex(sha512(message))).toBe(digest);
  });
});

describe("Ed25519: RFC 8032 §7.1, TEST 1", () => {
  const secret = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
  const publicKey = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";
  const signature = "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b";

  it("открытый ключ, подпись пустого сообщения и её проверка", () => {
    expect(hex(ed25519.getPublicKey(secret))).toBe(publicKey);
    expect(hex(ed25519.sign(new Uint8Array(0), secret))).toBe(signature);
    expect(ed25519.verify(fromHex(signature), new Uint8Array(0), fromHex(publicKey))).toBe(true);
  });

  it("подпись другого сообщения не проходит", () => {
    expect(ed25519.verify(fromHex(signature), new Uint8Array([1]), fromHex(publicKey))).toBe(false);
  });
});
