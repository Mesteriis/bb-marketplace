// Серверный CryptoPort на node:crypto — настоящие scrypt и Ed25519, независимые от реализации интерфейса (P4-01b).
// Только для тестов: боевой адаптер даёт P3C-06.
import { createPrivateKey, createPublicKey, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { CryptoPort } from "../../src/core/application/assurance/crypto-port.ts";
import { createTestSigner, testVerifier } from "./federation-ed25519-test-crypto.ts";

const PKCS8_PREFIX = "302e020100300506032b657004220420";

export const nodeOwnerCrypto: CryptoPort = {
  deriveSeed: (passphrase, { salt, N, r, p }) =>
    scryptSync(passphrase, Buffer.from(salt, "hex"), 32, { N, r, p, maxmem: 256 * 1024 * 1024 }).toString("hex"),
  publicKey(seed) {
    const key = createPrivateKey({ key: Buffer.concat([Buffer.from(PKCS8_PREFIX, "hex"), Buffer.from(seed, "hex")]), format: "der", type: "pkcs8" });
    return createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32).toString("hex");
  },
  sign: (seed, message) => createTestSigner(seed).sign(Buffer.from(message)),
  verify: (publicKey, message, signature) => testVerifier.verify(publicKey, Buffer.from(message), signature),
  equal: (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b)),
  randomHex: (bytes) => randomBytes(bytes).toString("hex"),
};
