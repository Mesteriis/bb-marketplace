// Двойник CryptoPort (P3B-03). НЕ криптография: детерминированная модель для тестов ядра, где важны свойства
// «чужой ключ не подходит», «изменённое сообщение не проходит». Боевая реализация (Ed25519, scrypt) — адаптер P3C-06.
import type { CryptoPort, KdfParams } from "../../src/core/application/assurance/crypto-port.ts";
import { sha256Hex } from "../../src/core/storage/hash-chain.ts";

export function createFakeCrypto(): CryptoPort & { readonly deriveCalls: number; readonly equalCalls: number } {
  let counter = 0;
  let deriveCalls = 0;
  let equalCalls = 0;
  const pub = (seed: string): string => sha256Hex(`pub|${seed}`);
  return {
    get deriveCalls() { return deriveCalls; },
    get equalCalls() { return equalCalls; },
    equal: (a, b) => { equalCalls += 1; return a === b; },
    deriveSeed(passphrase: string, kdf: KdfParams): string {
      deriveCalls += 1;
      return sha256Hex(`scrypt-double|${kdf.N}|${kdf.r}|${kdf.p}|${kdf.salt}|${passphrase}`);
    },
    publicKey: pub,
    sign: (seed, message) => sha256Hex(`sig|${pub(seed)}|${message}`),
    verify: (publicKey, message, signature) => sha256Hex(`sig|${publicKey}|${message}`) === signature,
    randomHex(bytes: number): string {
      let out = "";
      while (out.length < bytes * 2) out += sha256Hex(`rnd|${(counter += 1)}`);
      return out.slice(0, bytes * 2);
    },
  };
}
