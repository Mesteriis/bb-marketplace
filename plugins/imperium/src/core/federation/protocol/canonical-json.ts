// Каноническая сериализация JSON (RFC 8785, JCS) для подписи конвертов (ADR-0008 §3).
// Числа — по ECMAScript `Number::toString` (то, что требует JCS), строки — как `JSON.stringify`
// (экранирование управляющих знаков в нижнем регистре), ключи — по кодовым единицам UTF-16.
// Значения вне JSON (NaN, ±Infinity, undefined, bigint, функции, символы) отвергаются: подписывать их нельзя.

export class CanonicalJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CanonicalJsonError";
  }
}

/** Предел вложенности контейнеров (конверт — уровень 1). Рекурсия не глубже: переполнение стека на недоверенном вводе невозможно. */
export const MAX_JSON_DEPTH = 64;

// I-JSON (RFC 7493 §2.1), на котором стоит RFC 8785: одиночный суррогат в строке недопустим.
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

function str(text: string, path: string): string {
  if (LONE_SURROGATE.test(text)) throw new CanonicalJsonError(`${path}: одиночный суррогат в строке`);
  return JSON.stringify(text);
}

function writeNumber(value: number, path: string, safeIntegers: boolean): string {
  if (!Number.isFinite(value)) throw new CanonicalJsonError(`${path}: число не конечное`);
  if (safeIntegers && Number.isInteger(value) && !Number.isSafeInteger(value)) {
    throw new CanonicalJsonError(`${path}: целое вне ±(2^53−1) передаётся строкой`);
  }
  return JSON.stringify(value);
}

function writeContainer(value: object, path: string, depth: number, safeIntegers: boolean): string {
  if (depth > MAX_JSON_DEPTH) throw new CanonicalJsonError(`${path}: вложенность больше ${MAX_JSON_DEPTH}`);
  if (Array.isArray(value)) return `[${value.map((item, i) => write(item, `${path}[${i}]`, depth + 1, safeIntegers)).join(",")}]`;
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new CanonicalJsonError(`${path}: не простой объект`);
  const entries = Object.keys(value).sort().map((key) => {
    const item = (value as Record<string, unknown>)[key];
    return `${str(key, path)}:${write(item, `${path}.${key}`, depth + 1, safeIntegers)}`;
  });
  return `{${entries.join(",")}}`;
}

function write(value: unknown, path: string, depth: number, safeIntegers: boolean): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "string":
      return str(value, path);
    case "number":
      return writeNumber(value, path, safeIntegers);
    case "object": {
      return writeContainer(value, path, depth, safeIntegers);
    }
    default:
      throw new CanonicalJsonError(`${path}: значение типа ${typeof value} не JSON`);
  }
}

const isOpening = (c: number): boolean => c === 0x5b || c === 0x7b;
const isClosing = (c: number): boolean => c === 0x5d || c === 0x7d;

/** Вложенность текста JSON глубже предела — без рекурсии и без разбора (строки и экранирование учтены). */
export function exceedsJsonDepth(text: string, max: number = MAX_JSON_DEPTH): boolean {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 0x5c) i += 1;
      else if (c === 0x22) inString = false;
    } else if (c === 0x22) inString = true;
    else if (isOpening(c)) {
      depth += 1;
      if (depth > max) return true;
    } else if (isClosing(c)) depth -= 1;
  }
  return false;
}

export interface CanonicalOptions {
  /** Целые вне ±(2^53−1) отвергаются: при разборе они округляются (ADR-0008 §3, «большие целые — строками»). Для конвертов — всегда. */
  readonly safeIntegers?: boolean;
}

/** Каноническая строка JCS. Бросает `CanonicalJsonError` на значении, которого нет в JSON. */
export function canonicalize(value: unknown, options: CanonicalOptions = {}): string {
  return write(value, "$", 1, options.safeIntegers === true);
}

/** Те же знаки в UTF-8: именно эти байты подписываются. */
export function canonicalBytes(value: unknown, options: CanonicalOptions = {}): Uint8Array {
  return utf8Encode(canonicalize(value, options));
}

// В ядре нет `TextEncoder`/`TextDecoder` (tsconfig.core.json без DOM и node): кодирование — здесь, без зависимостей.

function appendUtf8(out: number[], cp: number): void {
  if (cp < 0x80) out.push(cp);
  else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
  else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
}

/** UTF-8 строки. Одиночный суррогат кодируется как U+FFFD (канонические строки их не содержат: `JSON.stringify` их экранирует). */
export function utf8Encode(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
        i += 1;
      }
    }
    if (cp >= 0xd800 && cp <= 0xdfff) cp = 0xfffd;
    appendUtf8(out, cp);
  }
  return Uint8Array.from(out);
}

function sequenceHead(b: number): { need: number; cp: number; min: number } | null {
  if (b < 0x80) return { need: 0, cp: b, min: 0 };
  if (b >= 0xc2 && b <= 0xdf) return { need: 1, cp: b & 0x1f, min: 0x80 };
  if (b >= 0xe0 && b <= 0xef) return { need: 2, cp: b & 0x0f, min: 0x800 };
  if (b >= 0xf0 && b <= 0xf4) return { need: 3, cp: b & 0x07, min: 0x10000 };
  return null;
}

const invalidScalar = (cp: number, min: number): boolean =>
  cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff);

/** Строгий UTF-8: `null` на обрыве, «короткой» форме, суррогатах и значениях выше U+10FFFF. */
export function utf8Decode(bytes: Uint8Array): string | null {
  let text = "";
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i] as number;
    const head = sequenceHead(b);
    if (head === null) return null;
    const { need, min } = head;
    let cp = head.cp;
    if (need > 0 && i + need >= bytes.length) return null;
    for (let k = 1; k <= need; k += 1) {
      const c = bytes[i + k] as number;
      if ((c & 0xc0) !== 0x80) return null;
      cp = (cp << 6) | (c & 0x3f);
    }
    if (invalidScalar(cp, min)) return null;
    text += String.fromCodePoint(cp);
    i += need + 1;
  }
  return text;
}
