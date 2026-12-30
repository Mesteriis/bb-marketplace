// Адаптер криптографии узла (P31-01): Ed25519 и SHA-256 через node:crypto (в ядре `node:*` запрещён, ADR-0007).
// Файл ключа 0600 в каталоге плагина ведёт адаптер секретов (P3C-04: O_NOFOLLOW, режим, атомарная запись); здесь — только
// математика. Материал приватного ключа — PKCS#8 DER в base64: непрозрачная строка для ключницы. Своих примитивов нет.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import type { NodeCryptoPort } from "../../core/federation/key-store-port.ts";

/** Сырой публичный ключ Ed25519 — последние 32 байта SPKI DER (префикс фиксирован: 12 байт). */
const RAW_KEY_BYTES = 32;

const rawPublicHex = (spki: Buffer): string => spki.subarray(spki.length - RAW_KEY_BYTES).toString("hex");

export function createNodeCrypto(): NodeCryptoPort {
  return {
    generateKeyPair() {
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      return {
        publicKeyHex: rawPublicHex(publicKey.export({ type: "spki", format: "der" })),
        privateMaterial: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
      };
    },
    publicKeyOf(privateMaterial) {
      try {
        const key = createPrivateKey({ key: Buffer.from(privateMaterial, "base64"), format: "der", type: "pkcs8" });
        if (key.asymmetricKeyType !== "ed25519") return null;
        return rawPublicHex(createPublicKey(key).export({ type: "spki", format: "der" }));
      } catch {
        // Текст ошибки node:crypto не пересылается: он может содержать фрагменты разбираемых данных.
        return null;
      }
    },
    sha256Hex: (bytes) => createHash("sha256").update(bytes).digest("hex"),
  };
}
