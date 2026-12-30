// Строгий JSON для ABI Rust-ядра (ADR-0013 §3а): та же закрытая грамматика, те же 16 кодов и тот же порядок проверок,
// что и у кодека `imperium-bridge/src/codec.rs`. Прямой `JSON.parse` на ответе ядра запрещён: он берёт последний из
// дублей ключей и молча нормализует `-0`, `1.0`, `1e3`. Единственный файл адаптеров, где разрешён разбор JSON-текста.
//
// Грамматика: объект, массив, строка (UTF-8), целое `-?(0|[1-9][0-9]*)` в ±(2^53−1), true/false/null. Пробелы
// RFC 8259 (U+0020, U+0009, U+000A, U+000D) допустимы вокруг значения и между токенами. Отказ: дубли ключей (после
// снятия экранирования), одиночный суррогат, неэкранированный U+0000…U+001F, BOM, комментарии, хвостовая запятая,
// текст после значения, не-UTF-8, глубина больше 64 (корень = 1, скаляр не считается), размер больше лимита.
import { canonicalize } from "../../core/federation/protocol/canonical-json.ts";

/** Закрытый перечень причин отказа (16): те же имена, что `CodecErrorKind::code()` в Rust. */
export type StrictJsonCode =
  | "empty" | "bom" | "invalid_utf8" | "syntax" | "literal" | "comment" | "trailing_comma" | "trailing_data"
  | "duplicate_key" | "number_format" | "number_range" | "bad_escape" | "lone_surrogate" | "control_char" | "depth"
  | "size_limit";

export class StrictJsonError extends Error {
  readonly code: StrictJsonCode;
  /** Смещение первого неверного байта (с 0); для `strictEncode` — путь в значении. */
  readonly offset: number;
  constructor(code: StrictJsonCode, offset: number, detail?: string, readonly params?: { what: "elements" }) {
    super(detail === undefined ? `${code} at byte ${offset}` : `${code}: ${detail}`);
    this.name = "StrictJsonError";
    this.code = code;
    this.offset = offset;
  }
}

export const STRICT_JSON_MAX_DEPTH = 64;
export const STRICT_JSON_MAX_LEN = 16 * 1024 * 1024;
const MAX_SAFE = Number.MAX_SAFE_INTEGER;
/** Строгий UTF-8: ошибка при любой невалидной последовательности; BOM не срезается. */
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const utf8Text = new TextEncoder();

const isWs = (b: number | undefined): boolean => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;
const isDigit = (b: number | undefined): boolean => b !== undefined && b >= 0x30 && b <= 0x39;
const isAlpha = (b: number | undefined): boolean => b !== undefined && ((b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a));

/** Длина хвоста и нижняя граница кодовой точки по первому байту последовательности; `null` — недопустимый первый байт. */
function sequenceShape(b: number): { need: number; min: number; cp: number } | null {
  if (b >= 0xc2 && b <= 0xdf) return { need: 1, min: 0x80, cp: b & 0x1f };
  if (b >= 0xe0 && b <= 0xef) return { need: 2, min: 0x800, cp: b & 0x0f };
  if (b >= 0xf0 && b <= 0xf4) return { need: 3, min: 0x10000, cp: b & 0x07 };
  return null;
}

/** Кодовая точка многобайтной последовательности с `i`; `-1` — последовательность неверна. */
function decodeSequence(bytes: Uint8Array, i: number, shape: { need: number; min: number; cp: number }): number {
  if (i + shape.need >= bytes.length) return -1; // обрыв последовательности
  let cp = shape.cp;
  for (let k = 1; k <= shape.need; k += 1) {
    const c = bytes[i + k] as number;
    if ((c & 0xc0) !== 0x80) return -1;
    cp = (cp << 6) | (c & 0x3f);
  }
  const surrogate = cp >= 0xd800 && cp <= 0xdfff;
  return cp < shape.min || cp > 0x10ffff || surrogate ? -1 : cp;
}

/** Первая невалидная позиция UTF-8 (как `valid_up_to` в Rust). */
function utf8ValidUpTo(bytes: Uint8Array): number {
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i] as number;
    if (b < 0x80) {
      i += 1;
      continue;
    }
    const shape = sequenceShape(b);
    if (shape === null || decodeSequence(bytes, i, shape) < 0) return i;
    i += shape.need + 1;
  }
  return bytes.length;
}

/** Короткие экранирования: код символа после обратной косой → результат. */
const SIMPLE_ESCAPES = new Map<number, string>([[0x22, '"'], [0x5c, "\\"], [0x2f, "/"], [0x62, "\b"], [0x66, "\f"], [0x6e, "\n"], [0x72, "\r"], [0x74, "\t"]]);

class Parser {
  pos = 0;
  tokens = 0;

  token(): void {
    this.tokens += 1;
    if (this.tokens > 1_000_000) throw new StrictJsonError("size_limit", this.pos, undefined, { what: "elements" });
  }

  constructor(readonly bytes: Uint8Array, readonly decimals = false) {}

  fail(code: StrictJsonCode, offset: number = this.pos): never {
    throw new StrictJsonError(code, offset);
  }

  skipWs(): void {
    while (isWs(this.bytes[this.pos])) this.pos += 1;
  }

  /** Недопустимый байт на месте токена: `/` — комментарий, иначе синтаксис; конец входа — синтаксис. */
  unexpected(): never {
    return this.fail(this.bytes[this.pos] === 0x2f ? "comment" : "syntax");
  }

  root(): unknown {
    this.skipWs();
    const value = this.value(0);
    this.skipWs();
    if (this.bytes[this.pos] === 0x2f) this.fail("comment");
    if (this.pos !== this.bytes.length) this.fail("trailing_data");
    return value;
  }

  value(depth: number): unknown {
    const b = this.bytes[this.pos];
    if (b === 0x2c) return this.fail("trailing_comma");
    if (b === 0x7b || b === 0x5b) {
      if (depth >= STRICT_JSON_MAX_DEPTH) return this.fail("depth");
      this.token();
      return b === 0x7b ? this.object(depth + 1) : this.array(depth + 1);
    }
    if (b === 0x22) {
      this.token();
      return this.string();
    }
    if (b === 0x2d || isDigit(b)) return this.number();
    return this.bareWord(b);
  }

  /** `true`/`false`/`null` и всё, что на них похоже, но числом или контейнером не является. */
  bareWord(b: number | undefined): unknown {
    if (!isAlpha(b) && b !== 0x2b && b !== 0x2e) return this.unexpected();
    this.token();
    if (b === 0x74) return this.literal("true", true);
    if (b === 0x66) return this.literal("false", false);
    if (b === 0x6e) return this.literal("null", null);
    if (b === 0x2b || b === 0x2e) return this.fail("number_format");
    return this.fail("literal");
  }

  literal(word: string, value: boolean | null): boolean | null {
    for (let i = 0; i < word.length; i += 1) if (this.bytes[this.pos + i] !== word.charCodeAt(i)) return this.fail("literal");
    if (isAlpha(this.bytes[this.pos + word.length])) return this.fail("literal");
    this.pos += word.length;
    return value;
  }

  /** Целая часть без знака: `0` или `[1-9][0-9]*`; позиция остаётся за последней цифрой. */
  integerDigits(start: number): void {
    const first = this.bytes[this.pos];
    if (first === 0x30) {
      this.pos += 1;
      if (isDigit(this.bytes[this.pos])) this.fail("number_format", start); // ведущий ноль
      return;
    }
    if (first !== undefined && first >= 0x31 && first <= 0x39) {
      while (isDigit(this.bytes[this.pos])) this.pos += 1;
      return;
    }
    this.fail(isAlpha(first) ? "literal" : "number_format", start);
  }

  number(): number {
    this.token();
    const start = this.pos;
    const negative = this.bytes[this.pos] === 0x2d;
    if (negative) this.pos += 1;
    const digits = this.pos;
    this.integerDigits(start);
    const after = this.bytes[this.pos];
    if (after === 0x2e || after === 0x65 || after === 0x45) return this.decimal(start);
    let magnitude = 0;
    for (let i = digits; i < this.pos; i += 1) {
      magnitude = magnitude * 10 + ((this.bytes[i] as number) - 0x30);
      if (magnitude > MAX_SAFE) return this.fail("number_range", start);
    }
    if (negative && magnitude === 0) return this.fail("number_format", start); // «-0»
    return negative ? -magnitude : magnitude;
  }

  // Дроби нужны только внешним замерам и политике. На проводе Rust остаются целые.
  decimal(start: number): number {
    if (!this.decimals) return this.fail("number_format", start);
    if (this.bytes[this.pos] === 0x2e) {
      this.pos += 1;
      this.decimalDigits(start);
    }
    if (this.bytes[this.pos] === 0x65 || this.bytes[this.pos] === 0x45) {
      this.pos += 1;
      if (this.bytes[this.pos] === 0x2b || this.bytes[this.pos] === 0x2d) this.pos += 1;
      this.decimalDigits(start);
    }
    const number = Number(utf8.decode(this.bytes.subarray(start, this.pos)));
    if (!Number.isFinite(number) || Math.abs(number) > MAX_SAFE) return this.fail("number_range", start);
    if (Object.is(number, -0)) return this.fail("number_format", start);
    return number;
  }

  decimalDigits(start: number): void {
    if (!isDigit(this.bytes[this.pos])) this.fail("number_format", start);
    while (isDigit(this.bytes[this.pos])) this.pos += 1;
  }

  hex4(escAt: number, code: StrictJsonCode): number {
    let unit = 0;
    for (let i = 0; i < 4; i += 1) {
      const b = this.bytes[this.pos];
      if (b === undefined) return this.fail(code, escAt);
      let d: number;
      if (b >= 0x30 && b <= 0x39) d = b - 0x30;
      else if (b >= 0x61 && b <= 0x66) d = b - 0x61 + 10;
      else if (b >= 0x41 && b <= 0x46) d = b - 0x41 + 10;
      else return this.fail(code, escAt);
      unit = unit * 16 + d;
      this.pos += 1;
    }
    return unit;
  }

  unicodeEscape(escAt: number): string {
    const unit = this.hex4(escAt, "bad_escape");
    if (unit >= 0xd800 && unit < 0xdc00) {
      if (this.bytes[this.pos] !== 0x5c || this.bytes[this.pos + 1] !== 0x75) return this.fail("lone_surrogate", escAt);
      this.pos += 2;
      const low = this.hex4(escAt, "lone_surrogate");
      if (low < 0xdc00 || low >= 0xe000) return this.fail("lone_surrogate", escAt);
      return String.fromCharCode(unit, low);
    }
    if (unit >= 0xdc00 && unit < 0xe000) return this.fail("lone_surrogate", escAt);
    return String.fromCharCode(unit);
  }

  /** Одиночное экранирование после `\\`; позиция уже стоит на символе после `\\`. */
  escape(): string {
    const escAt = this.pos - 1;
    const e = this.bytes[this.pos];
    if (e === undefined) return this.fail("bad_escape", escAt);
    this.pos += 1;
    if (e === 0x75) return this.unicodeEscape(escAt);
    const simple = SIMPLE_ESCAPES.get(e);
    return simple === undefined ? this.fail("bad_escape", escAt) : simple;
  }

  string(): string {
    this.pos += 1; // открывающая кавычка
    let out = "";
    for (;;) {
      const run = this.pos;
      for (let b = this.bytes[this.pos]; b !== undefined && b !== 0x22 && b !== 0x5c && b >= 0x20; b = this.bytes[this.pos]) this.pos += 1;
      if (this.pos > run) out += utf8.decode(this.bytes.subarray(run, this.pos));
      const b = this.bytes[this.pos];
      if (b === undefined) return this.fail("syntax");
      this.pos += 1;
      if (b === 0x22) return out;
      if (b < 0x20) return this.fail("control_char", this.pos - 1);
      out += this.escape(); // обратная косая
    }
  }

  /** После элемента: запятая или закрывающая скобка. `true` — контейнер закончен. */
  afterItem(close: number): boolean {
    this.skipWs();
    const b = this.bytes[this.pos];
    if (b === 0x2c) {
      const comma = this.pos;
      this.pos += 1;
      this.skipWs();
      if (this.bytes[this.pos] === close) return this.fail("trailing_comma", comma);
      return false;
    }
    if (b === close) {
      this.pos += 1;
      return true;
    }
    return this.unexpected();
  }

  array(depth: number): unknown[] {
    this.pos += 1;
    const items: unknown[] = [];
    this.skipWs();
    if (this.bytes[this.pos] === 0x5d) {
      this.pos += 1;
      return items;
    }
    for (;;) {
      this.skipWs();
      items.push(this.value(depth));
      if (this.afterItem(0x5d)) return items;
    }
  }

  object(depth: number): Record<string, unknown> {
    this.pos += 1;
    const out: Record<string, unknown> = {};
    const seen = new Set<string>();
    this.skipWs();
    if (this.bytes[this.pos] === 0x7d) {
      this.pos += 1;
      return out;
    }
    for (;;) {
      this.skipWs();
      if (this.bytes[this.pos] === 0x2c) return this.fail("trailing_comma");
      if (this.bytes[this.pos] !== 0x22) return this.unexpected();
      this.token();
      const keyAt = this.pos;
      const key = this.string();
      // Повторный ключ замечается в момент чтения ключа, до значения (Q6).
      if (seen.has(key)) return this.fail("duplicate_key", keyAt);
      seen.add(key);
      this.skipWs();
      if (this.bytes[this.pos] !== 0x3a) return this.unexpected();
      this.pos += 1;
      this.skipWs();
      const value = this.value(depth);
      // `__proto__` — обычное свойство, а не смена прототипа.
      if (key === "__proto__") Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
      else out[key] = value;
      if (this.afterItem(0x7d)) return out;
    }
  }
}

/**
 * Разбор по ADR-0013 §3а. Порядок проверок (Q6): размер → пустой вход → UTF-8 всего входа → BOM → один проход слева
 * направо (побеждает первая по позиции ошибка). Бросает только `StrictJsonError`.
 */
export function strictParse(bytes: Uint8Array, limit: number = STRICT_JSON_MAX_LEN, options: { decimals?: boolean } = {}): unknown {
  if (bytes.length > limit) throw new StrictJsonError("size_limit", 0);
  if (bytes.every(isWs)) throw new StrictJsonError("empty", 0);
  try {
    utf8.decode(bytes);
  } catch {
    throw new StrictJsonError("invalid_utf8", utf8ValidUpTo(bytes));
  }
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) throw new StrictJsonError("bom", 0);
  return new Parser(bytes, options.decimals).root();
}

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

function checkScalar(value: unknown, path: string): boolean {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "string") {
    if (LONE_SURROGATE.test(value)) throw new StrictJsonError("lone_surrogate", 0, `${path}: одиночный суррогат`);
    return true;
  }
  if (typeof value === "number") {
    if (!Number.isInteger(value) || Object.is(value, -0)) throw new StrictJsonError("number_format", 0, `${path}: число не целое или −0`);
    if (!Number.isSafeInteger(value)) throw new StrictJsonError("number_range", 0, `${path}: целое вне ±(2^53−1)`);
    return true;
  }
  if (typeof value !== "object") throw new StrictJsonError("syntax", 0, `${path}: значение типа ${typeof value} не JSON`);
  return false;
}

function checkArray(value: unknown[], path: string, depth: number): void {
  for (let i = 0; i < value.length; i += 1) {
    if (!(i in value)) throw new StrictJsonError("syntax", 0, `${path}[${i}]: пропуск в массиве`);
    checkValue(value[i], `${path}[${i}]`, depth + 1);
  }
}

function checkObject(value: object, path: string, depth: number): void {
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new StrictJsonError("syntax", 0, `${path}: не простой объект`);
  for (const key of Object.keys(value)) {
    if (LONE_SURROGATE.test(key)) throw new StrictJsonError("lone_surrogate", 0, `${path}: одиночный суррогат в ключе`);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) throw new StrictJsonError("syntax", 0, `${path}.${key}: свойство-аксессор`);
    checkValue(descriptor.value, `${path}.${key}`, depth + 1);
  }
}

function checkContainer(value: object, path: string, depth: number): void {
  if (depth > STRICT_JSON_MAX_DEPTH) throw new StrictJsonError("depth", 0, `${path}: вложенность больше ${STRICT_JSON_MAX_DEPTH}`);
  if (Array.isArray(value)) checkArray(value, path, depth);
  else checkObject(value, path, depth);
}

function checkValue(value: unknown, path: string, depth: number): void {
  if (!checkScalar(value, path)) checkContainer(value as object, path, depth);
}

/**
 * Каноническая запись значения (JCS) для запроса к ядру. Отвергает: `undefined`, `NaN`, `±Infinity`, нецелые, `-0`,
 * целые вне ±(2^53−1), `BigInt`, непростые объекты, аксессоры и дыры в массивах, одиночный суррогат, глубину больше 64,
 * итог больше лимита. Бросает только `StrictJsonError`.
 */
export function strictEncode(value: unknown, limit: number = STRICT_JSON_MAX_LEN): Uint8Array {
  try {
    checkValue(value, "$", 1);
    const bytes = utf8Text.encode(canonicalize(value));
    if (bytes.length > limit) throw new StrictJsonError("size_limit", 0, "итог больше лимита");
    return bytes;
  } catch (error) {
    if (error instanceof StrictJsonError) throw error;
    throw new StrictJsonError("syntax", 0, `значение не кодируется: ${error instanceof Error ? error.name : "ошибка"}`);
  }
}
