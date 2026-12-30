// Единый перечень чувствительных имён (P7-08d, D329): его читают вымарывание (`redact.ts` модуля `context`) и проверка
// копии (`backup/verify.ts`). Лежит в `storage`: `context` от него зависеть вправе, а обратно — нет.

/** Части имени: ищутся в имени без разделителей и регистра (`X-Api-Key`, `private_key` — одно и то же). */
export const PARTS: readonly string[] = [
  "token", "passw", "passphrase", "passcode", "pwd", "secret", "private", "apikey", "accesskey", "signingkey", "nodekey",
  "gwkey", "sshkey", "masterkey", "encryptionkey", "clientkey", "authorization", "cookie", "credential", "mnemonic",
  "hmac", "seed", "certpem", "jwt", "connectionstring", "парол",
];
/** Только целые слова имени; в проверке копии не применяются. */
export const WHOLE_WORDS: readonly string[] = ["pass", "auth", "otp", "dsn", "bearer"];

const KEY_ENDING = /_key\b/i;

// Короткие части: в случайном идентификаторе ключа (`revoked:<id>`) встречаются сами, поэтому в проверке копии —
// только целым словом имени.
const BOUNDED: readonly string[] = ["jwt", "pwd"];
const WORD_EDGE = /[^\p{L}\p{N}]+|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/u;

/** Случайные номера в ключах `meta`: ULID, UUID и номера BB. Буквы в них случайны и ничего не называют. */
const RANDOM_ID = /(?<![A-Za-z0-9_])(?:[0-7][0-9A-HJKMNP-TV-Z]{25}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|(?:thr|proj|node|env)_[A-Za-z0-9]{8,12})(?![A-Za-z0-9_])/g;
/** Хвост записи об уборке веток — имя ветки проекта: данные, а не имя записи. */
const BRANCH_TAIL = /^(pipeline:tidy-refs:(?:card|attempt):[^:]+):[^]*$/;

/**
 * Ключ `meta`, похожий на секрет, — по контексту проверки копии: без слов-исключений вымарывания, плюс окончание `_key`.
 * Это быстрый отказ по имени, а не основная проверка: она по содержимому.
 */
export function isSecretMetaKey(metaKey: string): boolean {
  const key = metaKey.replace(BRANCH_TAIL, "$1").replace(RANDOM_ID, ":");
  const compact = key.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const words = key.split(WORD_EDGE).map((word) => word.toLowerCase().replace(/\d+$/, ""));
  return PARTS.some((part) => (BOUNDED.includes(part) ? words.includes(part) : compact.includes(part))) || KEY_ENDING.test(key);
}
