// Хэш-цепочка журнала (C-EVT-1, data-schema.md §7, Q-12): hash = SHA-256(canonical(...)) по формуле формата строки
// (`event.hash_format`): 1 — {prev_hash, id, origin_node_id, origin_seq, action, entity_refs, payload}; 2 (P3A-05c, пишется
// всегда) — те же семь и hash_format, actor, reason, permission, command_id, correlation_id, causation_id, result,
// confidence, source_ts. Цепочка — по источнику (`origin_node_id`), у первой записи prev_hash — константа GENESIS_HASH;
// номер формата внутри источника не убывает. Защита — от случайной порчи, НЕ от процесса с правами на базу: тот пересчитает хэши.
// SHA-256 написан здесь, потому что в `src/core` нельзя `node:*`, а WebCrypto асинхронна и не входит в lib ядра.
import type { SqlReader } from "./sql-port.ts";

/** prev_hash первой записи источника. */
export const GENESIS_HASH = "0".repeat(64);

export interface EntityRef {
  readonly type: string;
  readonly id: string;
  readonly rev: number;
}

// ── SHA-256 (FIPS 180-4) ─────────────────────────────────────────────────────────────────────────

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Байты одной кодовой точки. */
function pushCodePoint(out: number[], cp: number): void {
  if (cp < 0x80) out.push(cp);
  else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
  else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
}

/** UTF-8 по кодовым точкам; одиночный суррогат кодируется как U+FFFD (как у TextEncoder). */
function utf8(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    // codePointAt склеивает пару суррогатов в одну точку, одиночный суррогат возвращает как есть.
    const cp = text.codePointAt(i)!;
    if (cp > 0xffff) i++;
    pushCodePoint(out, cp >= 0xd800 && cp <= 0xdfff ? 0xfffd : cp);
  }
  return out;
}

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

export function sha256Hex(text: string): string {
  const bytes = utf8(text);
  const bitLength = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength >>> 0;
  for (const word of [high, low]) bytes.push((word >>> 24) & 255, (word >>> 16) & 255, (word >>> 8) & 255, word & 255);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let t = 0; t < 16; t++) {
      const j = offset + t * 4;
      w[t] = ((bytes[j]! << 24) | (bytes[j + 1]! << 16) | (bytes[j + 2]! << 8) | bytes[j + 3]!) >>> 0;
    }
    for (let t = 16; t < 64; t++) {
      const w15 = w[t - 15]!;
      const w2 = w[t - 2]!;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[t] = (w[t - 16]! + s0 + w[t - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h as unknown as [number, number, number, number, number, number, number, number];
    for (let t = 0; t < 64; t++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[t]! + w[t]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0; h[1] = (h[1]! + b) >>> 0; h[2] = (h[2]! + c) >>> 0; h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0; h[5] = (h[5]! + f) >>> 0; h[6] = (h[6]! + g) >>> 0; h[7] = (h[7]! + hh) >>> 0;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
}

// ── Каноническая запись ──────────────────────────────────────────────────────────────────────────

/** Значение не представимо канонически (Date, Map, Set, класс, undefined, функция, NaN …): молчаливой потери данных нет. */
export class CanonicalJsonError extends Error {
  override readonly name = "CanonicalJsonError";
}

/**
 * JSON с ключами по алфавиту (кодовые единицы UTF-16) и без пробелов. Допустимы только простые объекты
 * (прототип `Object.prototype` или `null`) и плотные массивы без лишних свойств, строки, конечные числа,
 * `true|false|null`. `undefined` у ключа объекта пропускается (data-schema.md §7, N-2); в массиве и на верхнем уровне,
 * как и всё прочее (Date, Map, Set, класс, функция, символы-ключи, неперечислимые поля, геттеры, разреженный массив,
 * циклическая ссылка, чрезмерная глубина), — `CanonicalJsonError`.
 */
export function canonicalJson(value: unknown): string {
  try {
    return encode(value, []);
  } catch (error) {
    if (error instanceof RangeError) throw new CanonicalJsonError("слишком глубокая вложенность");
    throw error;
  }
}

// Проверки вынесены из `encode` в вызовы, которые возвращаются до рекурсии: лишних кадров на уровень вложенности нет,
// поэтому предельная глубина не уменьшается.
function encode(value: unknown, path: readonly object[]): string {
  if (value === null) return "null";
  if (typeof value !== "object") return encodeScalar(value);
  const names = checkedNames(value, path);
  const next = [...path, value];
  if (Array.isArray(value)) {
    if (names.length !== value.length + 1) throw new CanonicalJsonError("разреженный массив или лишние свойства массива");
    return `[${Array.from({ length: value.length }, (_, i) => encode(value[i], next)).join(",")}]`;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  if (proto !== Object.prototype && proto !== null) throw new CanonicalJsonError("не простой объект (Date, Map, Set или класс)");
  const record = value as Record<string, unknown>;
  const parts = names
    .filter((k) => record[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${encode(record[k], next)}`);
  return `{${parts.join(",")}}`;
}

function encodeScalar(value: unknown): string {
  switch (typeof value) {
    case "number":
      if (!Number.isFinite(value)) throw new CanonicalJsonError("число не конечно");
      return JSON.stringify(value);
    case "string":
    case "boolean":
      return JSON.stringify(value);
    default:
      throw new CanonicalJsonError(`недопустимый тип ${typeof value}`);
  }
}

/** Имена свойств объекта или массива; отказы в порядке: цикл, ключ-символ, затем свойства по именам. */
function checkedNames(value: object, path: readonly object[]): string[] {
  if (path.includes(value)) throw new CanonicalJsonError("циклическая ссылка");
  const names = Object.getOwnPropertyNames(value);
  if (Object.getOwnPropertySymbols(value).length > 0) throw new CanonicalJsonError("ключ-символ");
  for (const name of names) requireDataProperty(value, name);
  return names;
}

/** Только перечислимое поле-значение; исключение — `length` массива. */
function requireDataProperty(value: object, name: string): void {
  const d = Object.getOwnPropertyDescriptor(value, name) as PropertyDescriptor;
  if (d.get !== undefined || d.set !== undefined) throw new CanonicalJsonError(`геттер или сеттер «${name}»`);
  if (!d.enumerable && !(Array.isArray(value) && name === "length")) throw new CanonicalJsonError(`неперечислимое поле «${name}»`);
}

// ── Хэш события и проверка цепочки ───────────────────────────────────────────────────────────────

export interface EventHashInput {
  readonly prevHash: string;
  readonly id: string;
  readonly originNodeId: string;
  readonly originSeq: number;
  readonly action: string;
  readonly entityRefs: readonly EntityRef[];
  readonly payload: unknown;
}

/**
 * Единственное место, где хэш-цепочка получает хэш-функцию: `computeEventHash` (а значит, запись и `verifyChain`) идёт
 * только через неё. Замена реализации (порт `Hasher`, решение архитектора по S-1) — правка этой строки.
 */
export const CHAIN_HASH: (text: string) => string = sha256Hex;

const baseObject = (input: EventHashInput) => ({
  prev_hash: input.prevHash,
  id: input.id,
  origin_node_id: input.originNodeId,
  origin_seq: input.originSeq,
  action: input.action,
  entity_refs: input.entityRefs,
  payload: input.payload ?? null,
});

/** Формула формата 1: только проверка строк, записанных до P3A-05c. Журнал ею не пишет. */
export function computeEventHash(input: EventHashInput): string {
  return CHAIN_HASH(canonicalJson(baseObject(input)));
}

/** Номер формата, которым пишет журнал. */
export const EVENT_HASH_FORMAT = 2;

/** Факты источника, покрытые форматом 2; отсутствующее значение — `null`. */
export interface EventFacts {
  readonly actor: unknown;
  readonly reason: string | null;
  readonly permission: unknown;
  readonly commandId: string | null;
  readonly correlationId: string | null;
  readonly causationId: string | null;
  readonly result: string;
  readonly confidence: string;
  readonly sourceTs: number;
}

/**
 * Текст в том виде, в каком его вернёт база: SQLite хранит UTF-8, одиночный суррогат читается обратно как U+FFFD.
 * Без этого честная запись с таким текстом не сходилась бы со своим хэшем. JSON-колонки экранируют суррогат сами.
 */
const asStored = <T extends string | null>(text: T): T => (text === null ? text : (text.replace(/\p{Cs}/gu, "\uFFFD") as T));

export function computeEventHashV2(input: EventHashInput & EventFacts): string {
  return CHAIN_HASH(
    canonicalJson({
      ...baseObject(input),
      id: asStored(input.id),
      origin_node_id: asStored(input.originNodeId),
      action: asStored(input.action),
      hash_format: EVENT_HASH_FORMAT,
      actor: input.actor,
      reason: asStored(input.reason),
      permission: input.permission,
      command_id: asStored(input.commandId),
      correlation_id: asStored(input.correlationId),
      causation_id: asStored(input.causationId),
      result: asStored(input.result),
      confidence: asStored(input.confidence),
      source_ts: input.sourceTs,
    }),
  );
}

export type ChainVerdict = { readonly ok: true } | { readonly ok: false; readonly firstBadSeq: number };

interface ChainRow {
  id: string;
  origin_seq: number;
  prev_hash: string | null;
  hash: string | null;
  action: string;
  entity_refs_json: string | null;
  payload_json: string | null;
  hash_format: number | null;
  actor_json: string | null;
  reason: string | null;
  permission_json: string | null;
  command_id: string | null;
  correlation_id: string | null;
  causation_id: string | null;
  result: string;
  confidence: string;
  source_ts: number;
}

export const CHAIN_COLUMNS =
  "id, origin_seq, prev_hash, hash, action, entity_refs_json, payload_json, hash_format, actor_json, reason, permission_json, command_id, correlation_id, causation_id, result, confidence, source_ts";

/**
 * Номер формата по источнику не убывает (D814): журнал пишет только формат 2, поэтому строка формата 1 после строки
 * формата 2 — порча, где бы она ни стояла. Есть ли у источника строка формата 2 не позже `seq`.
 */
const hasFormat2 = (reader: SqlReader, originNodeId: string, seq: number): boolean =>
  reader.get("SELECT 1 AS found FROM event WHERE origin_node_id = ? AND origin_seq <= ? AND hash_format = ? LIMIT 1", [originNodeId, seq, EVENT_HASH_FORMAT]) !== undefined;

/** Проверка одной записи-точки: пересчёт её хэша из содержимого (N-10) и сверка с ожидаемым. */
export function checkRecord(reader: SqlReader, originNodeId: string, seq: number, expectedHash: string): "ok" | "missing" | "mismatch" {
  const row = reader.get<ChainRow>(`SELECT ${CHAIN_COLUMNS} FROM event WHERE origin_node_id = ? AND origin_seq = ?`, [originNodeId, seq]);
  if (row === undefined) return "missing";
  if (row.hash_format === 1 && hasFormat2(reader, originNodeId, seq - 1)) return "mismatch";
  return row.hash === expectedHash && rowHash(row, originNodeId) === expectedHash ? "ok" : "mismatch";
}

const parsedOrNull = (json: string | null): unknown => (json === null ? null : JSON.parse(json));

const baseInput = (row: ChainRow, originNodeId: string): EventHashInput => ({
  prevHash: row.prev_hash ?? "",
  id: row.id,
  originNodeId,
  originSeq: row.origin_seq,
  action: row.action,
  entityRefs: row.entity_refs_json === null ? [] : (JSON.parse(row.entity_refs_json) as EntityRef[]),
  payload: parsedOrNull(row.payload_json),
});

const factsOf = (row: ChainRow): EventFacts => ({
  actor: parsedOrNull(row.actor_json),
  reason: row.reason,
  permission: parsedOrNull(row.permission_json),
  commandId: row.command_id,
  correlationId: row.correlation_id,
  causationId: row.causation_id,
  result: row.result,
  confidence: row.confidence,
  sourceTs: row.source_ts,
});

/** Хэш строки формулой её формата. `null` — запись испорчена: неизвестный формат либо нечитаемое содержимое. */
function rowHash(row: ChainRow, originNodeId: string): string | null {
  if (row.hash_format !== 1 && row.hash_format !== EVENT_HASH_FORMAT) return null;
  try {
    const base = baseInput(row, originNodeId);
    return row.hash_format === 1 ? computeEventHash(base) : computeEventHashV2({ ...base, ...factsOf(row) });
  } catch {
    return null;
  }
}

export interface ChainCheckpoint {
  readonly seq: number;
  readonly hash: string;
}

export type ChainScan =
  | { readonly ok: true; readonly last: ChainCheckpoint | undefined }
  | { readonly ok: false; readonly firstBadSeq: number };

/** Звено цепочки порвано: формат понижен, не тот `prev_hash`, нет хэша либо он не сходится с содержимым. */
const brokenLink = (row: ChainRow, originNodeId: string, expectedPrev: string, afterFormat2: boolean): boolean =>
  (afterFormat2 && row.hash_format === 1) || row.prev_hash !== expectedPrev || row.hash === null || rowHash(row, originNodeId) !== row.hash;

/**
 * Проверяет записи источника с `origin_seq` больше контрольной точки (без точки — с начала); `prev_hash` первой
 * проверяемой записи должен равняться `hash` точки. Возвращает последнюю проверенную запись.
 */
export function scanChain(reader: SqlReader, originNodeId: string, from?: ChainCheckpoint): ChainScan {
  const rows = reader.all<ChainRow>(
    `SELECT ${CHAIN_COLUMNS} FROM event WHERE origin_node_id = ? AND origin_seq > ? ORDER BY origin_seq ASC`,
    [originNodeId, from?.seq ?? 0],
  );
  let expectedPrev = from?.hash ?? GENESIS_HASH;
  let last: ChainCheckpoint | undefined = from;
  let afterFormat2 = from !== undefined && hasFormat2(reader, originNodeId, from.seq);
  for (const row of rows) {
    if (brokenLink(row, originNodeId, expectedPrev, afterFormat2)) return { ok: false, firstBadSeq: row.origin_seq };
    expectedPrev = row.hash as string;
    last = { seq: row.origin_seq, hash: expectedPrev };
    afterFormat2 ||= row.hash_format === EVENT_HASH_FORMAT;
  }
  return { ok: true, last };
}

/** Проверяет цепочку одного источника по возрастанию `origin_seq`; возвращает `origin_seq` первой плохой записи. */
export function verifyChain(reader: SqlReader, originNodeId: string): ChainVerdict {
  const scan = scanChain(reader, originNodeId);
  return scan.ok ? { ok: true } : scan;
}
