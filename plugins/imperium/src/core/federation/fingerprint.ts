// Отпечаток публичного ключа узла (ADR-0008 §2): SHA-256 над 32 байтами ключа, hex в нижнем регистре (64 знака).
import type { NodeCryptoPort } from "./key-store-port.ts";

const PUBLIC_KEY_HEX = /^[0-9a-f]{64}$/;

/** `null` — ключ не 64 знака hex в нижнем регистре. */
export function fingerprintOf(crypto: Pick<NodeCryptoPort, "sha256Hex">, publicKeyHex: string): string | null {
  if (!PUBLIC_KEY_HEX.test(publicKeyHex)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) bytes[i] = Number.parseInt(publicKeyHex.slice(i * 2, i * 2 + 2), 16);
  return crypto.sha256Hex(bytes);
}
