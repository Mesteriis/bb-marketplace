// Порты идентичности узла (P31-01, ADR-0007 §«Последствия»: в ядре нет `node:crypto`, подпись и хеширование — через порт).
// Реализация — src/adapters/bb/federation-key-store.ts. Значения приватных ключей через эти типы не попадают в журналы и ошибки.
import type { SecretsPort } from "../ports/index.ts";

/** Криптография узла: Ed25519 и SHA-256 над байтами. Синхронная; собственных примитивов в ядре нет. */
export interface NodeCryptoPort {
  /** Новая пара. `publicKeyHex` — 32 байта ключа, 64 знака hex в нижнем регистре; `privateMaterial` — непрозрачная строка для ключницы. */
  generateKeyPair(): { readonly publicKeyHex: string; readonly privateMaterial: string };
  /** Публичный ключ (hex) по материалу; `null` — материал не ключ Ed25519. Не бросает исключений. */
  publicKeyOf(privateMaterial: string): string | null;
  /** SHA-256 байтов, hex в нижнем регистре. */
  sha256Hex(bytes: Uint8Array): string;
}

/**
 * Хранилище приватного материала: файл 0600 в каталоге плагина (D6). Это часть `SecretsPort`; отказы:
 * `AdapterRejected reason=key_file_mode` — права шире 0600 или ссылка; `reason=key_missing` — `meta.key_state='key_missing'`.
 */
export type NodeKeyStorePort = Pick<SecretsPort, "readNodeKey" | "writeNodeKey">;
