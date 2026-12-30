// P3C-06 (T301): серверная часть `CryptoPort` на `node:crypto` — проверка подписи, сравнение и случайные байты. Фраза
// владельца на сервер не приходит, поэтому вывода ключа и подписи здесь нет: они в панели (`src/ui/owner/crypto.ts`).
import { createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";
import type { ServerCryptoPort } from "../../core/application/assurance/crypto-port.ts";

/** Заголовок SPKI для сырого ключа Ed25519 (RFC 8410). */
const SPKI_PREFIX = "302a300506032b6570032100";
const PUBLIC_KEY = /^[0-9a-f]{64}$/;
const SIGNATURE = /^[0-9a-f]{128}$/;

/** Негодная форма или точка вне кривой — `false`: значения приходят из базы и запроса. */
function verifySignature(publicKey: string, message: string, signature: string): boolean {
  if (!PUBLIC_KEY.test(publicKey) || !SIGNATURE.test(signature)) return false;
  try {
    const key = createPublicKey({ key: Buffer.from(SPKI_PREFIX + publicKey, "hex"), format: "der", type: "spki" });
    return verify(null, Buffer.from(message, "utf8"), key, Buffer.from(signature, "hex"));
  } catch {
    return false;
  }
}

function equalInConstantTime(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

export const createServerCrypto = (): ServerCryptoPort => ({
  verify: verifySignature,
  equal: equalInConstantTime,
  randomHex: (bytes) => randomBytes(bytes).toString("hex"),
});
