// ULID: 128 бит, первый символ ≤ 7. ULID (id строк) и UUIDv7 (кластерные ID). Чистые функции: время и случайные байты приходят снаружи (порт Ids).
import { fail, ok, type Result } from "./errors.ts";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const UUID7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_MS = 2 ** 48 - 1;

function checkInput(ms: number, random: Uint8Array): Result<true> {
  if (!Number.isInteger(ms) || ms < 0 || ms > MAX_MS) {
    return fail("invalid_id", "Время для идентификатора должно быть целым числом миллисекунд от 0 до 2^48−1.");
  }
  if (random.length < 10) return fail("invalid_id", "Для идентификатора нужно минимум 10 случайных байт.");
  return ok(true);
}

/** 48 бит времени (мс) + 80 бит случайных → 26 символов Crockford base32. */
export function encodeUlid(ms: number, random: Uint8Array): Result<string> {
  const check = checkInput(ms, random);
  if (!check.ok) return check;
  let n = BigInt(ms);
  for (let i = 0; i < 10; i += 1) n = (n << 8n) | BigInt(random[i] ?? 0);
  let out = "";
  for (let i = 0; i < 26; i += 1) {
    out = CROCKFORD[Number(n & 31n)] + out;
    n >>= 5n;
  }
  return ok(out);
}
export const isUlid = (s: string): boolean => ULID_RE.test(s);

/** UUIDv7: 48 бит времени, версия 7, вариант 10, остальное случайное. */
export function encodeUuidV7(ms: number, random: Uint8Array): Result<string> {
  const check = checkInput(ms, random);
  if (!check.ok) return check;
  const b = new Uint8Array(16);
  let t = BigInt(ms);
  for (let i = 5; i >= 0; i -= 1) {
    b[i] = Number(t & 255n);
    t >>= 8n;
  }
  for (let i = 0; i < 10; i += 1) b[6 + i] = random[i] ?? 0;
  b[6] = 0x70 | ((b[6] ?? 0) & 0x0f);
  b[8] = 0x80 | ((b[8] ?? 0) & 0x3f);
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return ok(`${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`);
}
export const isUuidV7 = (s: string): boolean => UUID7_RE.test(s);
