// Замена чувствительного значения ссылкой `credential_ref:<id>` (P7-08, R20, threat-model §4.6). Чистый модуль ядра.
// Текст модели несёт только ссылку; значение выдаётся отдельно и лишь при выданном разрешении.
// Здесь же — поиск значения в любой записи текста (percent, `\`-экранирование) и склейка найденных интервалов:
// ими пользуются сканер (`scan.ts`) и вымарывание (`redact.ts`). Регулярные выражения из значений не строятся.
export const CREDENTIAL_REF_PREFIX = "credential_ref:";
export const REDACTED = "[redacted]";
/** Ссылка записи «только маскировать»: значение заменяется отметкой, а не ссылкой (прежнее значение настройки, Q-48). */
export const MASK_ONLY = "";

export type SensitiveResult<T> = { ok: true; value: T } | { ok: false; code: string };

export interface SecretEntry {
  ref: string;
  value: string;
}

export interface Span {
  start: number;
  end: number;
}

// Идентификатор: строчные латинские буквы, цифры, `-` и `_`; начинается с буквы или цифры; до 64 знаков.
const REF_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export function credentialRef(id: string): SensitiveResult<string> {
  if (!REF_ID.test(id)) return { ok: false, code: "invalid_ref" };
  return { ok: true, value: CREDENTIAL_REF_PREFIX + id };
}

export function secretEntry(ref: string, value: string): SensitiveResult<SecretEntry> {
  if (!REF_ID.test(ref)) return { ok: false, code: "invalid_ref" };
  if (value.length === 0) return { ok: false, code: "invalid_secret" };
  return { ok: true, value: { ref, value } };
}

// ── Представления текста: исходный и раскодированные; позиции переводятся обратно в исходный текст. ──

export interface View {
  readonly text: string;
  source(start: number, end: number): Span;
}

interface Piece {
  chars: string;
  length: number;
}

type Reader = (text: string, at: number) => Piece | null;

const HEX2 = /^[0-9a-fA-F]{2}$/;
const HEX4 = /^[0-9a-fA-F]{4}$/;

function percentByte(text: string, at: number): number {
  const hex = text.slice(at + 1, at + 3);
  return text[at] === "%" && HEX2.test(hex) ? Number.parseInt(hex, 16) : -1;
}

function utf8Length(lead: number): number {
  if (lead >= 0xc2 && lead < 0xe0) return 2;
  if (lead >= 0xe0 && lead < 0xf0) return 3;
  return lead >= 0xf0 && lead < 0xf5 ? 4 : 0;
}

function decodeSequence(sequence: string): string | null {
  try {
    return decodeURIComponent(sequence);
  } catch {
    return null;
  }
}

const readPercent: Reader = (text, at) => {
  const lead = percentByte(text, at);
  if (lead < 0) return null;
  if (lead < 0x80) return { chars: String.fromCharCode(lead), length: 3 };
  const length = 3 * utf8Length(lead);
  const chars = length === 0 ? null : decodeSequence(text.slice(at, at + length));
  return chars === null ? { chars: "\uFFFD", length: 3 } : { chars, length };
};

const ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", '"': '"', "'": "'", "\\": "\\", "/": "/", $: "$", "`": "`" };

function readCode(text: string, at: number, digits: number, shape: RegExp): Piece | null {
  const hex = text.slice(at + 2, at + 2 + digits);
  return hex.length === digits && shape.test(hex) ? { chars: String.fromCharCode(Number.parseInt(hex, 16)), length: 2 + digits } : null;
}

const readEscape: Reader = (text, at) => {
  if (text[at] !== "\\") return null;
  const next = text[at + 1] ?? "";
  if (next === "u") return readCode(text, at, 4, HEX4);
  if (next === "x") return readCode(text, at, 2, HEX2);
  return Object.hasOwn(ESCAPES, next) ? { chars: ESCAPES[next] as string, length: 2 } : null;
};

// Form-кодирование: `+` — пробел, а `%2B` — настоящий плюс, поэтому оба читаются за один проход.
const readForm: Reader = (text, at) => (text[at] === "+" ? { chars: " ", length: 1 } : readPercent(text, at));

// Позиции переводятся по таблице только раскодированных кусков: между ними текст совпадает с прежним знак в знак.
interface Table {
  // Четвёрки: начало и конец куска в раскодированном тексте, начало и конец в прежнем.
  rows: Int32Array;
  count: number;
}

// Последний кусок, начинающийся не позже `at`, либо -1.
function rowBefore(table: Table, at: number): number {
  let low = 0;
  let high = table.count;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((table.rows[4 * middle] as number) <= at) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** Где в прежнем тексте начинается (`end = false`) или кончается (`end = true`) знак с номером `at`. */
function sourceAt(table: Table, at: number, end: boolean): number {
  const row = rowBefore(table, at);
  if (row < 0) return at + Number(end);
  const [, outEnd, inStart, inEnd] = table.rows.subarray(4 * row, 4 * row + 4) as unknown as [number, number, number, number];
  if (at < outEnd) return end ? inEnd : inStart;
  return inEnd + (at - outEnd) + Number(end);
}

// Таблица растёт по числу кусков: заранее под худший случай память не выделяется.
function addPiece(table: Table, row: readonly [number, number, number, number]): void {
  if (4 * table.count === table.rows.length) {
    const grown = new Int32Array(2 * table.rows.length);
    grown.set(table.rows);
    table.rows = grown;
  }
  table.rows.set(row, 4 * table.count++);
}

function textOf(codes: Uint16Array): string {
  const parts: string[] = [];
  for (let at = 0; at < codes.length; at += 8192) parts.push(String.fromCharCode.apply(null, codes.subarray(at, at + 8192) as unknown as number[]));
  return parts.join("");
}

// `codes` — общий рабочий буфер обхода: раскодированный текст не длиннее исходного.
function decode(view: View, marker: string, read: Reader, codes: Uint16Array): View | null {
  const { text } = view;
  if (!text.includes(marker)) return null;
  const table: Table = { rows: new Int32Array(64), count: 0 };
  let size = 0;
  let changed = false;
  for (let at = 0; at < text.length; ) {
    const piece = read(text, at);
    if (piece === null) {
      codes[size++] = text.charCodeAt(at++);
      continue;
    }
    changed = true;
    if (piece.length > 1) addPiece(table, [size, size + piece.chars.length, at, at + piece.length]);
    for (let i = 0; i < piece.chars.length; i++) codes[size++] = piece.chars.charCodeAt(i);
    at += piece.length;
  }
  if (!changed) return null;
  return {
    text: textOf(codes.subarray(0, size)),
    source: (start, end) => view.source(sourceAt(table, start, false), sourceAt(table, end - 1, true)),
  };
}

const DECODERS: ReadonlyArray<readonly [string, Reader]> = [["%", readPercent], ["+", readForm], ["\\", readEscape]];
const MAX_LAYERS = 3;

/**
 * Обходит исходный текст и всё, что получается раскодированием percent, form и `\`-записи (до трёх слоёв).
 * Обход в глубину: одновременно живы только таблицы одной ветки, а не всех представлений.
 */
export function eachView(text: string, visit: (view: View) => void): void {
  // Глубина, на которой текст уже встречался: найденный ближе к исходному раскрывается ещё раз.
  const seen = new Map([[text, 0]]);
  const codes = new Uint16Array(text.length);
  const walk = (view: View, depth: number): void => {
    if (depth === MAX_LAYERS) return;
    for (const [marker, read] of DECODERS) {
      const decoded = decode(view, marker, read, codes);
      if (decoded === null) continue;
      const known = seen.get(decoded.text);
      if (known !== undefined && known <= depth + 1) continue;
      seen.set(decoded.text, depth + 1);
      if (known === undefined) visit(decoded);
      walk(decoded, depth + 1);
    }
  };
  const root = textView(text);
  visit(root);
  walk(root, 0);
}

/** Текст с отметками на месте интервалов; позиции переводятся обратно — отметка целиком в свой интервал. */
export function markedView(view: View, spans: readonly Span[]): View {
  const table: Table = { rows: new Int32Array(64), count: 0 };
  let shift = 0;
  for (const { start, end } of clusters(spans)) {
    addPiece(table, [start + shift, start + shift + REDACTED.length, start, end]);
    shift += REDACTED.length - (end - start);
  }
  return {
    text: splice(view.text, spans, () => REDACTED),
    source: (start, end) => view.source(sourceAt(table, start, false), sourceAt(table, end - 1, true)),
  };
}

export const textView = (text: string): View => ({ text, source: (start, end) => ({ start, end }) });

/** Текст без совпадений образца (образец с флагом `g`); позиции переводятся обратно. `null` — совпадений нет. */
export function cutView(view: View, pattern: RegExp): View | null {
  const table: Table = { rows: new Int32Array(64), count: 0 };
  const parts: string[] = [];
  let done = 0;
  let size = 0;
  for (const cut of view.text.matchAll(pattern)) {
    parts.push(view.text.slice(done, cut.index));
    size += cut.index - done;
    done = cut.index + cut[0].length;
    addPiece(table, [size, size, cut.index, done]);
  }
  if (done === 0) return null;
  parts.push(view.text.slice(done));
  return { text: parts.join(""), source: (start, end) => view.source(sourceAt(table, start, false), sourceAt(table, end - 1, true)) };
}

// ── Поиск значения: все вхождения, включая перекрывающиеся, за линейное число сравнений. ──

/** Наименьший период строки (префикс-функция). */
function period(needle: string): number {
  const prefix = new Int32Array(needle.length);
  for (let i = 1, k = 0; i < needle.length; i++) {
    while (k > 0 && needle[i] !== needle[k]) k = prefix[k - 1] as number;
    if (needle[i] === needle[k]) k++;
    prefix[i] = k;
  }
  return needle.length - (prefix[needle.length - 1] as number);
}

/** Интервалы, покрывающие все вхождения: соседние по периоду вхождения склеиваются сразу. */
function occurrences(text: string, needle: string): Span[] {
  let at = text.indexOf(needle);
  if (at < 0) return [];
  const step = period(needle);
  const tail = needle.slice(needle.length - step);
  const found: Span[] = [];
  while (at >= 0) {
    let last = at;
    while (text.startsWith(tail, last + needle.length)) last += step;
    found.push({ start: at, end: last + needle.length });
    at = text.indexOf(needle, last + Math.max(step, needle.length - step + 1));
  }
  return found;
}

/** Формы значения: как есть, без пробелов по краям (значение из файла), с LF вместо CRLF. Пустые не ищутся. */
export function needles(value: string): string[] {
  const forms = [value, value.trim(), value.trim().replaceAll("\r\n", "\n")];
  return [...new Set(forms)].filter((form) => form.trim().length > 0);
}

/** Интервалы исходного текста, где значение встречается в этом представлении. */
export function valueSpans(view: View, forms: readonly string[]): Span[] {
  const found: Span[] = [];
  for (const needle of forms) {
    for (const hit of occurrences(view.text, needle)) found.push(view.source(hit.start, hit.end));
  }
  return found;
}

// ── Склейка и замена. ──

/** Уже поставленные отметки и ссылки: совпадение целиком внутри них не заменяется (повторный проход не портит текст). */
export function protectedSpans(text: string, refs: readonly string[]): Span[] {
  return literalSpans(text, [REDACTED, CREDENTIAL_REF_PREFIX, ...refs.map((ref) => CREDENTIAL_REF_PREFIX + ref)]);
}

function literalSpans(text: string, literals: readonly string[]): Span[] {
  return clusters(literals.flatMap((literal) => occurrences(text, literal))).map(({ start, end }) => ({ start, end }));
}

export function unprotected<T extends Span>(spans: readonly T[], shields: readonly Span[]): T[] {
  return spans.filter((span) => {
    let low = 0;
    let high = shields.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((shields[middle] as Span).start <= span.start) low = middle + 1;
      else high = middle;
    }
    return low === 0 || (shields[low - 1] as Span).end < span.end;
  });
}

export interface Cluster<T extends Span> extends Span {
  members: T[];
}

/** Объединение пересекающихся интервалов: от пересекающихся значений не остаётся хвостов. */
export function clusters<T extends Span>(spans: readonly T[]): Cluster<T>[] {
  const out: Cluster<T>[] = [];
  for (const span of [...spans].sort((a, b) => a.start - b.start || b.end - a.end)) {
    const current = out.at(-1);
    if (current !== undefined && span.start < current.end) {
      current.end = Math.max(current.end, span.end);
      current.members.push(span);
    } else out.push({ start: span.start, end: span.end, members: [span] });
  }
  return out;
}

export function splice<T extends Span>(text: string, spans: readonly T[], label: (cluster: Cluster<T>) => string): string {
  const out: string[] = [];
  let done = 0;
  for (const cluster of clusters(spans)) {
    out.push(text.slice(done, cluster.start), label(cluster));
    done = cluster.end;
  }
  out.push(text.slice(done));
  return out.join("");
}

interface RefSpan extends Span {
  ref: string;
}

// Значение, накрывающее всё пересечение, даёт одну ссылку; частичное пересечение — все участвующие ссылки.
function refLabel(cluster: Cluster<RefSpan>): string {
  const whole = cluster.members.find((m) => m.start === cluster.start && m.end === cluster.end);
  const refs = whole === undefined ? [...new Set(cluster.members.map((m) => m.ref))] : [whole.ref];
  return refs.map((ref) => (ref === MASK_ONLY ? REDACTED : CREDENTIAL_REF_PREFIX + ref)).join(" ");
}

// Части находок сканера, не накрытые ссылками: оба списка отсортированы и без пересечений — проход линейный.
function uncovered(findings: readonly Span[], refs: readonly Span[]): RefSpan[] {
  const rest: RefSpan[] = [];
  let at = 0;
  for (const finding of clusters(findings)) {
    let start = finding.start;
    while (at < refs.length && (refs[at] as Span).end <= start) at++;
    for (let i = at; i < refs.length && (refs[i] as Span).start < finding.end; i++) {
      const ref = refs[i] as Span;
      if (ref.start > start) rest.push({ start, end: ref.start, ref: "" });
      start = Math.max(start, ref.end);
    }
    if (start < finding.end) rest.push({ start, end: finding.end, ref: "" });
  }
  return rest;
}

/** Известные значения — ссылками; остаток находок сканера вокруг них и помимо них — отметкой (P7-08d). */
export function replaceValues(text: string, entries: readonly SecretEntry[], findings: readonly Span[] = []): string {
  const forms = entries.map(({ ref, value }) => ({ ref, forms: needles(value) }));
  const found: RefSpan[] = [];
  eachView(text, (view) => {
    for (const entry of forms) {
      for (const span of valueSpans(view, entry.forms)) found.push({ ...span, ref: entry.ref });
    }
  });
  const ids = entries.map((e) => e.ref);
  const refs = unprotected(found, protectedSpans(text, ids));
  // Уже стоящие отметки и ссылки из списка остаются и внутри находки; всё остальное в ней скрывается.
  const rest = uncovered(findings, clusters([...refs, ...literalSpans(text, [REDACTED, ...ids.map((id) => CREDENTIAL_REF_PREFIX + id)])]));
  return splice(text, [...refs, ...rest], (cluster) => (cluster.members.every((m) => m.ref === "") ? REDACTED : refLabel(cluster)));
}

export function resolveCredential(
  ref: string,
  grants: ReadonlySet<string>,
  store: ReadonlyMap<string, string>,
): SensitiveResult<string> {
  if (!REF_ID.test(ref)) return { ok: false, code: "invalid_ref" };
  if (!grants.has(ref)) return { ok: false, code: "not_granted" };
  const value = store.get(ref);
  if (value === undefined) return { ok: false, code: "unknown_ref" };
  return { ok: true, value };
}
