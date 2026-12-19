// Двойник NodeCryptoPort (P31-01) для тестов ядра: детерминированные «ключи» без настоящей подписи.
// Приватный материал — строка с меткой `fake-priv-`, публичный ключ — 64 hex-знака из SHA-256 материала.
// SHA-256 берётся из node:crypto (в тестах node:* разрешён). Не импортируется из src/**.
import { createHash } from "node:crypto";
import type { NodeCryptoPort } from "../../src/core/federation/key-store-port.ts";

export interface FakeNodeCrypto extends NodeCryptoPort {
  /** Сколько пар создано. */
  readonly generated: () => number;
}

export function createFakeNodeCrypto(): FakeNodeCrypto {
  let n = 0;
  const sha = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
  const publicOf = (material: string): string | null =>
    material.startsWith("fake-priv-") ? sha(new TextEncoder().encode(material)) : null;
  return {
    generated: () => n,
    generateKeyPair() {
      n += 1;
      const privateMaterial = `fake-priv-${n}-СЕКРЕТНЫЙ-МАТЕРИАЛ`;
      return { publicKeyHex: publicOf(privateMaterial) as string, privateMaterial };
    },
    publicKeyOf: publicOf,
    sha256Hex: sha,
  };
}
