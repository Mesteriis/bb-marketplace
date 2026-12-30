// P4-01b, T1558: криптография владельца в webview (ADR-0011 §2.3). Примитивы — только @noble/hashes и @noble/curves (D387,
// D390), и только в этом каталоге интерфейса (D854). Ключ из seed подписывает то, что ему дали.
import { ed25519 } from "@noble/curves/ed25519";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils";

/** Закрытый ключ: hex либо байты. */
export type Seed = string | Uint8Array;

export const publicKey = (seed: Seed): string => bytesToHex(ed25519.getPublicKey(seed));

/** Случайный закрытый ключ. */
export const randomSeed = (): Uint8Array => crypto.getRandomValues(new Uint8Array(32));

/** Подпись Ed25519 над UTF-8 сообщением, hex. */
export const sign = (seed: Seed, message: string): string => bytesToHex(ed25519.sign(utf8ToBytes(message), seed));

/** `bytes` байт из генератора webview, hex. */
export const randomHex = (bytes: number): string => bytesToHex(crypto.getRandomValues(new Uint8Array(bytes)));
