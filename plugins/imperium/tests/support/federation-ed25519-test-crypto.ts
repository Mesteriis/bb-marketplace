// Настоящий Ed25519 для тестов протокола (P31-02): подписант и проверяющий по портам ядра, на node:crypto.
// Только для тестов; ключи — публичные тестовые векторы (RFC 8032), не секреты. Не импортируется из src/**.
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import type { EnvelopeSignerPort } from "../../src/core/federation/protocol/envelope.ts";
import type { SignatureVerifierPort } from "../../src/core/federation/protocol/verify.ts";

const PKCS8_PREFIX = "302e020100300506032b657004220420";
const SPKI_PREFIX = "302a300506032b6570032100";

export function createTestSigner(seedHex: string): EnvelopeSignerPort {
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from(PKCS8_PREFIX, "hex"), Buffer.from(seedHex, "hex")]), format: "der", type: "pkcs8" });
  return { sign: (message) => sign(null, Buffer.from(message), key).toString("hex") };
}

export const testVerifier: SignatureVerifierPort = {
  verify(publicKeyHex, message, signatureHex) {
    try {
      const key = createPublicKey({ key: Buffer.concat([Buffer.from(SPKI_PREFIX, "hex"), Buffer.from(publicKeyHex, "hex")]), format: "der", type: "spki" });
      return verify(null, Buffer.from(message), key, Buffer.from(signatureHex, "hex"));
    } catch {
      return false;
    }
  },
};
