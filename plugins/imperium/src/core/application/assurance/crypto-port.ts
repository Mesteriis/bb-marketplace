// Порт криптографии (P3B-03, ADR-0011 §2.3). Ядро не пишет примитивов и не импортирует `node:*`: Ed25519 и scrypt даёт адаптер
// (`src/adapters/bb/crypto.ts`, P3C-06). Все значения — шестнадцатеричные строки; пассфраза уходит только в `deriveSeed`.

/** Параметры KDF владельца (ADR-0011 §2.3 п.1): scrypt(N=2^17, r=8, p=1, salt). */
export const OWNER_KDF = { N: 131072, r: 8, p: 1 } as const;

export interface KdfParams {
  /** Соль, hex, не короче 16 байт. */
  readonly salt: string;
  readonly N: number;
  readonly r: number;
  readonly p: number;
}

export interface CryptoPort {
  /** scrypt(пассфраза, параметры) → seed Ed25519, hex. */
  deriveSeed(passphrase: string, kdf: KdfParams): string;
  /** Публичный ключ Ed25519 по seed, hex. */
  publicKey(seed: string): string;
  /** Подпись Ed25519 над UTF-8 сообщением, hex. */
  sign(seed: string, message: string): string;
  verify(publicKey: string, message: string, signature: string): boolean;
  /** Сравнение двух hex-строк за постоянное время (хэши кодов восстановления). */
  equal(a: string, b: string): boolean;
  /** `bytes` случайных байт из криптостойкого источника, hex. */
  randomHex(bytes: number): string;
}

/** Всё, что нужно серверу (T301): фраза и ключ владельца на нём не появляются. */
export type ServerCryptoPort = Pick<CryptoPort, "verify" | "equal" | "randomHex">;
