// T1558 (D1204): ключ из своей фразы владельца — только в webview. Приведение фразы и предел длины те же, что называет сервер
// (`derivePhraseKey`); фраза и ключ никуда не пишутся. Примитивы — только @noble (D387, D390).
import { scryptAsync } from "@noble/hashes/scrypt";
import { hexToBytes, utf8ToBytes } from "@noble/hashes/utils";
import { OWNER_KDF, type KdfParams } from "../../core/application/assurance/crypto-port.ts";
import { MIN_PHRASE_CHARS, normalizePhrase } from "../../core/application/assurance/owner-proof.ts";
import { randomHex } from "./crypto.ts";

export const tooShort = (phrase: string): boolean => [...normalizePhrase(phrase)].length < MIN_PHRASE_CHARS;

/** Параметры новой фразы: соль своя на каждую. */
export const newKdf = (): KdfParams => ({ salt: randomHex(32), ...OWNER_KDF });

/** Ослабленные сервером параметры окно не принимает. */
export const strongEnough = ({ N, r, p, salt }: KdfParams): boolean =>
  N >= OWNER_KDF.N && r >= OWNER_KDF.r && p >= OWNER_KDF.p && /^([0-9a-f]{2}){16,}$/.test(salt);

/** Байты, чтобы вызывающий мог затереть ключ. Вывод занимает поток около 0,3 с: перед ним браузер успевает отрисовать окно. */
export async function phraseSeed(phrase: string, { salt, N, r, p }: KdfParams): Promise<Uint8Array> {
  const bytes = utf8ToBytes(normalizePhrase(phrase));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  return scryptAsync(bytes, hexToBytes(salt), { N, r, p, dkLen: 32 });
}
