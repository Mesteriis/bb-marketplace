// Вымарывание перед записью, в логах, argv, URL и экспорте (P7-08, R20, threat-model §4.6: «по списку ключей и
// шаблонам»). Чистый модуль ядра. При сомнении вымарывается; отметка не раскрывает ни части, ни длины значения.
import { PARTS, WHOLE_WORDS } from "../../storage/sensitive-names.ts";
import { SEQUENCE, guarded, splitSpans, wholeSpans } from "./scan.ts";
import {
  REDACTED, clusters, cutView, eachView, markedView, needles, protectedSpans, replaceValues, splice, textView, unprotected, valueSpans,
  type SecretEntry, type Span,
} from "./value-ref.ts";

export { REDACTED };

// ── Имя поля. ──

// `secret` — значение не пишется; `counter` — счётчик (пишутся только числа); `ref` — ссылка на учётные данные;
// `auth` — способ входа (пишется только из закрытого перечня, объект обходится); `webhook` — адрес вебхука.
type KeyClass = "secret" | "counter" | "ref" | "auth" | "webhook" | "plain";

interface KeyInfo {
  cls: KeyClass;
  header: boolean;
  words: string[];
}

const COUNTER_WORDS: readonly string[] = ["count", "limit", "budget", "used", "usage", "total", "max", "min", "estimate", "window", "size"];
const TOKEN_OWNERS: readonly string[] = ["access", "refresh", "api", "bearer", "session", "csrf"];
// `…_key` секретен, кроме перечисленных здесь открытых и служебных ключей записей. Другого перечня исключений нет.
const PLAIN_KEY_WORDS: readonly string[] = [
  "public", "pub", "idempotency", "dedupe", "dedup", "source", "primary", "foreign", "sort", "cache", "partition",
  "message", "label", "reason", "i18n", "issue", "task",
];
// Поля записей, названные `…_key`, но не секретные: только ровно такое написание (`STAGE_KEY` в окружении — секрет).
// `stage_key` — ключ стадии конвейера, его несут ошибки проверки версии и команды заявки (contract.md).
const PLAIN_FIELDS: readonly string[] = ["stage_key"];
// `token_type`, `cookie_policy`: имя говорит о свойстве, а не о значении.
const DESCRIPTORS: readonly string[] = ["policy", "source", "type", "kind", "mode", "status"];
// `credential_id`, `node_key_id` — номера записей, а не значения (`secret_id` и `token_id` под это не подпадают).
const IDENTIFIED: readonly string[] = ["credential", "credentials", "key", "keys"];
// `credential_ref_resolved_on`: после `ref` идёт не ссылка, а сведения о ней.
const REF_TAILS: readonly string[] = ["resolved", "on", "at", "by", "id", "type", "kind", "status"];

function keyWords(key: string): string[] {
  const split = key.replace(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/g, "_");
  return split.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0);
}

function hasPart(compact: string, except: string): boolean {
  return PARTS.some((part) => part !== except && compact.includes(part));
}

function isKeyName(words: readonly string[]): boolean {
  const last = words.at(-1);
  return words.length > 1 && (last === "key" || last === "keys") && !words.some((w) => PLAIN_KEY_WORDS.includes(w));
}

// Счётчик: `…tokens` или `token` рядом со словом учёта, без других секретных частей.
function isCounter(words: readonly string[], compact: string): boolean {
  if (!compact.includes("token") || hasPart(compact, "token")) return false;
  if (words.some((w) => TOKEN_OWNERS.includes(w))) return false;
  return words.includes("tokens") || words.some((w) => COUNTER_WORDS.includes(w));
}

function refClass(words: readonly string[]): KeyClass | null {
  const at = words.findIndex((w) => w === "ref" || w === "refs");
  if (at < 0) return null;
  const tail = words.slice(at + 1);
  return tail.length > 0 && tail.every((w) => REF_TAILS.includes(w)) ? "plain" : "ref";
}

function sensitiveClass(words: readonly string[], compact: string): KeyClass {
  if (isCounter(words, compact)) return "counter";
  const onlyAuth = words.includes("auth") && !hasPart(compact, "") && !isKeyName(words);
  return onlyAuth ? "auth" : "secret";
}

// Имя говорит о свойстве или номере записи.
function describes(words: readonly string[]): boolean {
  const last = words.at(-1) ?? "";
  if (words.length > 1 && DESCRIPTORS.includes(last)) return true;
  return (last === "id" || last === "ids") && IDENTIFIED.includes(words.at(-2) ?? "");
}

function isSensitiveName(words: readonly string[], compact: string): boolean {
  return hasPart(compact, "") || words.some((w) => WHOLE_WORDS.includes(w)) || isKeyName(words);
}

function keyClass(all: readonly string[]): KeyClass {
  // Имя содержит `webhook_url` (любое написание, приставка и суффикс) — адрес сам даёт доступ (D361). Проверяется
  // первым: ни описание (`…_type`), ни счётчик (`…_total`) это не отменяют.
  if (all.join("").includes("webhookurl")) return "webhook";
  if (describes(all)) return "plain";
  // `tokenizer` и `secretary` — другие слова.
  const words = all.filter((w) => !/^(tokeniz|secretar)/.test(w));
  const compact = words.join("");
  if (!isSensitiveName(words, compact)) return "plain";
  return refClass(words) ?? sensitiveClass(words, compact);
}

function keyInfo(key: string): KeyInfo {
  const words = keyWords(key);
  const compact = words.join("");
  return { words, cls: PLAIN_FIELDS.includes(key) ? "plain" : keyClass(words), header: compact.includes("authorization") || compact.includes("cookie") };
}

// `auth` тоже чувствителен: пишутся только значения из закрытого перечня.
export function isSensitiveKey(key: string): boolean {
  const { cls } = keyInfo(key);
  return cls === "secret" || cls === "auth" || cls === "webhook";
}

// ── Значение, которое можно оставить. ──

const REF_VALUE = /^credential_ref:[a-z0-9][a-z0-9_-]{0,63}$/;
// Имя ссылки без префикса (`credential_ref: "db-main"`): короткие слова через `-` или `_`.
const REF_NAME = /^[a-z][a-z0-9]{0,15}([_-][a-z0-9]{1,15}){0,4}$/;
const AUTH_KINDS = /^(none|oauth|basic|bearer|token|credential_ref)$/i;
const NUMBER = /^(\d{1,3}(,\d{3}){1,4}|\d{1,15}(\.\d{1,6})?[kKmM]?)$/;
const SCHEMA_TYPES: readonly unknown[] = ["string", "number", "integer", "boolean", "object", "array", "null"];
const SCHEMA_KEYS: readonly string[] = ["type", "format", "description", "title", "minLength", "maxLength", "nullable"];
const MAX_DEPTH = 200;

function numericOnly(value: unknown, depth: number): boolean {
  if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") return true;
  if (typeof value === "string") return NUMBER.test(value);
  if (depth > MAX_DEPTH || typeof value !== "object") return false;
  return Object.values(value).every((item) => numericOnly(item, depth + 1));
}

function isRefValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.every((item) => typeof item === "string" && REF_VALUE.test(item));
  return typeof value === "string" && (value === "" || value === REDACTED || REF_VALUE.test(value));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Описание поля (`{type: "string"}`) в схеме инструмента — не значение; `default` и примеры под это не подпадают.
function isSchema(value: unknown): boolean {
  return isObject(value) && SCHEMA_TYPES.includes(value.type) && Object.keys(value).every((k) => SCHEMA_KEYS.includes(k));
}

// Объект или JSON-текст (`auth_json`) обходится: секретные имена внутри проверяются сами.
function isAuth(value: unknown): boolean {
  if (isObject(value)) return true;
  return typeof value === "string" && (AUTH_KINDS.test(value) || value.startsWith("{"));
}

/** Можно ли обойти значение под именем этого класса, а не заменять его целиком. */
function mayKeep(cls: KeyClass, value: unknown): boolean {
  if (cls === "plain" || isRefValue(value)) return true;
  if (cls === "counter") return numericOnly(value, 0);
  if (cls === "ref") return typeof value === "string" && REF_NAME.test(value);
  if (typeof value === "boolean") return true;
  // Адрес вебхука заменяется целиком, каким бы ни был вид значения: схемы и объекты не щадятся.
  if (cls === "webhook") return false;
  if (cls === "auth") return isAuth(value);
  return isSchema(value);
}

// ── Значение в тексте: склеенные кавычки и парные скобки читаются до конца. ──

const QUOTES = "\"'`";

interface Source {
  text: string;
  // Кавычки, для которых дальше пары нет: повторно не ищется.
  unterminated: Map<string, number>;
}

interface Assignment {
  at: number;
  info: KeyInfo;
  inUrl: boolean;
  // Имя в кавычках (JSON): значение кончается на разделителе, а не в конце строки.
  quotedName: boolean;
  // `ключ: значение` с пробелом (YAML, заголовок, проза): значение — до конца строки.
  spacedColon: boolean;
  // `ключ=значение` без кавычек: за значением через пробел может идти его продолжение.
  spaces: boolean;
}

function stickyMatch(pattern: RegExp, text: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

function searchFrom(pattern: RegExp, text: string, at: number): number {
  pattern.lastIndex = at;
  return pattern.exec(text)?.index ?? text.length;
}

function lineEnd(text: string, at: number): number {
  return searchFrom(/[\r\n]/g, text, at);
}

/** Позиция за парной кавычкой или -1. */
function closingQuote(text: string, at: number, sameLine: boolean): number {
  const quote = text[at] as string;
  for (let i = at + 1; i < text.length; i++) {
    const c = text[i] as string;
    if (c === quote) return i + 1;
    if (sameLine && (c === "\n" || c === "\r")) return -1;
    if (c === "\\" && !(sameLine && "\r\n".includes(text[i + 1] ?? " "))) i++;
  }
  return -1;
}

// Открывающая кавычка значения может закрываться и на другой строке.
function openingQuote(source: Source, at: number): number {
  const quote = source.text[at] as string;
  if (at >= (source.unterminated.get(quote) ?? source.text.length)) return -1;
  const close = closingQuote(source.text, at, false);
  if (close < 0) source.unterminated.set(quote, at);
  return close;
}

// После кавычки значение кончилось, только если дальше разделитель; иначе это склейка (`'a''b'`, `"a"b`).
const AFTER_QUOTE = /$|[\s,;:}\])>]|\.(?=\s|$)|["'`](?=$|[\s,;:}\])>])/y;
const AFTER_QUOTE_URL = /$|[\s,;:}\])>&#]|\.(?=\s|$)|["'`](?=$|[\s,;:}\])>])/y;
const STOP = /\s|["'`](?=$|[\s,;:}\])>])/y;
const STOP_URL = /[\s&#]|["'`](?=$|[\s,;:}\])>])/y;

// `\` перед переводом строки его не поглощает: значение не уходит на следующую строку.
function charLength(text: string, at: number): number {
  return text[at] === "\\" && !"\r\n".includes(text[at + 1] ?? " ") ? 2 : 1;
}

/** Конец значения, начинающегося в `from`: все склеенные куски, в кавычках и без. `sameLine` — не дальше строки. */
function gluedEnd(source: Source, from: number, inUrl: boolean, sameLine = false): { end: number; closed: boolean } {
  const { text } = source;
  let at = from;
  let closedAt = -1;
  while (at < text.length) {
    const c = text[at] as string;
    const opening = at === from && QUOTES.includes(c);
    if (!opening && stickyMatch(inUrl ? STOP_URL : STOP, text, at) !== null) break;
    if (!QUOTES.includes(c)) {
      at += charLength(text, at);
      continue;
    }
    const close = opening && !sameLine ? openingQuote(source, at) : closingQuote(text, at, true);
    if (close < 0 && opening) return { end: lineEnd(text, at), closed: false };
    at = close < 0 ? at + 1 : close;
    closedAt = close;
    if (close >= 0 && stickyMatch(inUrl ? AFTER_QUOTE_URL : AFTER_QUOTE, text, at) !== null) break;
  }
  return { end: Math.min(at, text.length), closed: closedAt === at };
}

// Кавычки по краям значения остаются в тексте, всё между ними вымарывается.
function gluedSpan(source: Source, at: number, inUrl: boolean): Span {
  const { end, closed } = gluedEnd(source, at, inUrl);
  if (!QUOTES.includes(source.text[at] ?? " ")) return { start: at, end };
  return { start: at + 1, end: closed ? end - 1 : end };
}

/** Позиция за парной скобкой; незакрытая структура — до конца текста. */
function structureEnd(text: string, at: number): number {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const c = text[i] as string;
    if (c === "\\") i++;
    else if (QUOTES.includes(c)) i = Math.max(i, closingQuote(text, i, true) - 1);
    else if (c === "{" || c === "[") depth++;
    else if ((c === "}" || c === "]") && --depth === 0) return i + 1;
  }
  return text.length;
}

function structureSpan(source: Source, assignment: Assignment, whole: boolean): Span {
  const { at, inUrl } = assignment;
  let end = structureEnd(source.text, at);
  if (stickyMatch(AFTER_QUOTE, source.text, end) === null) end = gluedEnd(source, end, inUrl).end;
  return { start: at, end: whole ? Math.max(end, lineEnd(source.text, at)) : end };
}

const COUNTER_END = /[\s,;&}\])"']/g;

function counterSpan(source: Source, assignment: Assignment): Span {
  const { at } = assignment;
  const { text } = source;
  if (QUOTES.includes(text[at] ?? " ")) return gluedSpan(source, at, assignment.inUrl);
  return { start: at, end: searchFrom(COUNTER_END, text, at) };
}

const QUOTE_THEN_BREAK = /["'`][^\S\r\n]*[\r\n]/y;

// Конец значения заголовка: конец строки; кавычка, после которой сразу новая строка, читается до своей пары.
function headerEnd(source: Source, at: number): number {
  const line = lineEnd(source.text, at);
  return stickyMatch(QUOTE_THEN_BREAK, source.text, at) === null ? line : Math.max(line, openingQuote(source, at));
}

function pickSpan(source: Source, assignment: Assignment): Span {
  const { at, info, inUrl, quotedName } = assignment;
  const { text } = source;
  if (info.cls === "counter") return counterSpan(source, assignment);
  const whole = assignment.spacedColon || (info.header && !quotedName);
  if ("{[".includes(text[at] ?? " ") && !text.startsWith(REDACTED, at)) return structureSpan(source, assignment, whole);
  const quoted = QUOTES.includes(text[at] ?? " ");
  if (whole && !quoted) return { start: at, end: lineEnd(text, at) };
  if (info.header && !quotedName) return { start: at, end: headerEnd(source, at) };
  const span = gluedSpan(source, at, inUrl);
  return assignment.spaces && !quoted ? { start: at, end: continued(source, info.cls, span) } : span;
}

// Законченное значение, после которого ничего не продолжается: литерал или отметка с приклеенным знаком препинания.
const LITERAL = /^((null|undefined|true|false|none|string|number|boolean)[,;:.)\]}>"'`]*|\[redacted\][,;:.)\]}>"'`]+)$/;
const CLOSED = /[,;)\]}>"'`]/;
const GAP = /[^\S\r\n]+/y;
// Следующее слово — уже другое поле или флаг.
const NEXT_FIELD = /--?\p{L}|[\p{L}_][\p{L}\p{N}_.-]*(?:=|:(?=\s|$))/uy;

// Конец следующего слова того же значения либо `null`, если дальше уже не оно.
function nextWord(source: Source, end: number): number | null {
  const { text } = source;
  if (stickyMatch(GAP, text, end) === null) return null;
  const next = GAP.lastIndex;
  if (stickyMatch(NEXT_FIELD, text, next) !== null) return null;
  const after = gluedEnd(source, next, false, true).end;
  return after === next ? null : after;
}

/** `password=correct horse`: слова через пробел — часть пароля, пока не началось следующее поле. */
function continued(source: Source, cls: KeyClass, first: Span): number {
  const { text } = source;
  const word = text.slice(first.start, first.end);
  let { end } = first;
  if (LITERAL.test(word) || (cls === "auth" && AUTH_KINDS.test(word))) return end;
  // Скобка самой отметки значение не закрывает: `password=[redacted] хвост`.
  const open = (): boolean => (end === first.end && word === REDACTED) || !CLOSED.test(text[end - 1] ?? "");
  while (open()) {
    const after = nextWord(source, end);
    if (after === null) break;
    end = after;
  }
  // Запятая или скобка после последнего слова — уже не значение.
  return end > first.end && CLOSED.test(text[end - 1] ?? "") ? end - 1 : end;
}

const KEPT_IN_TEXT = /^(\[redacted\]|credential_ref:[a-z0-9][a-z0-9_-]{0,63}|null|undefined|true|false|none|string|number|boolean)[,;:.)\]}>"'`]*$/;
const TRAILING = ",;:.)]}>\"'`";
// Значение, уже заменённое отметкой или ссылкой.
const DONE_VALUE = /^(\[redacted\]|credential_ref:[a-z0-9][a-z0-9_-]{0,63})[,;:.)\]}>"'`]*$/;

// Обрезка с конца, а не регулярным выражением с `+$`: оно квадратично на длинной серии с другим знаком в конце.
function withoutTrailing(value: string): string {
  let end = value.length;
  while (end > 0 && TRAILING.includes(value[end - 1] as string)) end--;
  return value.slice(0, end);
}

function keptInText(cls: KeyClass, value: string): boolean {
  if (value === "" || KEPT_IN_TEXT.test(value)) return true;
  const bare = withoutTrailing(value);
  if (cls === "counter") return NUMBER.test(bare);
  if (cls === "ref") return REF_NAME.test(bare);
  return cls === "auth" && (AUTH_KINDS.test(bare) || value.startsWith("{"));
}

// Структура под счётчиком или способом входа не заменяется целиком: имена внутри проверяются сами.
function walkedStructure(cls: KeyClass, opener: string): boolean {
  return (cls === "counter" && "{[".includes(opener)) || (cls === "auth" && opener === "{");
}

const BODY_END = /[:={}[]/g;
const PADDED_CLOSE = /=*\s*\}/y;

/**
 * `auth: {⏎значение⏎}` — не карта, а значение на следующей строке (P7-08b): внутри нет ни разделителя имени, ни вложенности
 * (добавка `=` у base64 не в счёт). Скобки в одной строке (`auth={context}`) — как прежде.
 */
function wrappedBody(text: string, open: number): Span | null {
  let close = searchFrom(BODY_END, text, open + 1);
  if (text[close] === "=" && stickyMatch(PADDED_CLOSE, text, close) !== null) close = PADDED_CLOSE.lastIndex - 1;
  if (text[close] !== "}") return null;
  const body = text.slice(open + 1, close);
  const value = body.trim();
  if (value === "" || !/^[^\S\r\n]*[\r\n]/.test(body) || KEPT_IN_TEXT.test(value) || AUTH_KINDS.test(value)) return null;
  const start = open + 1 + body.indexOf(value);
  return { start, end: start + value.length };
}

function valueSpan(source: Source, assignment: Assignment): Span | null {
  const { at, info } = assignment;
  const { text } = source;
  // `token: } in JSON` — закрывающая скобка, а не значение.
  if (walkedStructure(info.cls, text[at] ?? " ")) return info.cls === "auth" ? wrappedBody(text, at) : null;
  if (stickyMatch(/[}\])](?=\s|$)/y, text, at) !== null) return null;
  // `auth='{…`: текст в кавычках, начатый с `{`, всё равно остаётся для разбора внутри (`keptInText`). Конец такого
  // значения не ищется: на повторе `auth='{` каждое следующее имя читало бы строку до конца — квадрат.
  if (info.cls === "auth" && QUOTES.includes(text[at] ?? " ") && text[at + 1] === "{") return null;
  const span = pickSpan(source, assignment);
  return keptInText(info.cls, text.slice(span.start, span.end).trimEnd()) ? null : span;
}

// ── Шаблоны: `ключ=значение`, флаги, пары «имя — значение», списки заголовков, userinfo, Bearer. ──

const NAME_RUN = /[\p{L}\p{N}_.-]+/gu;
const ASSIGN = /(?:\[\])?(["']?)\]?[^\S\r\n]*(===|!==|==|!=|=>|->|:=|=|:)([^\S\r\n]*)/y;
const NEXT_LINE = /\s+(?=["'`{[])/y;
const FLAG_GAP = /["']?(?:[^\S\r\n]|\\\r?\n)+(?!--)/y;
const REF_LITERAL = /credential_ref:[a-z0-9][a-z0-9_-]{0,63}(?![A-Za-z0-9_-])/y;
const URL_WORDS: readonly string[] = ["key", "sig", "signature", "auth"];

// В запросе и фрагменте URL секретны ещё `key`, `sig`, `signature`, `auth`.
function nameInfo(run: string, inUrl: boolean): KeyInfo {
  const info = keyInfo(run);
  const urlSecret = inUrl && info.cls === "plain" && info.words.some((w) => URL_WORDS.includes(w));
  return urlSecret ? { ...info, cls: "secret" } : info;
}

// Значение в кавычках или скобках может стоять на следующей строке (JSON с отступами).
function assigned(text: string, assign: RegExpExecArray, info: KeyInfo, inUrl: boolean): Assignment {
  const end = assign.index + assign[0].length;
  const wrapped = "\r\n".includes(text[end] ?? " ") && stickyMatch(NEXT_LINE, text, end) !== null;
  const quotedName = assign[1] !== "";
  // Значение в той же строке у имени без кавычек: после `: ` и после `=` либо `:` оно может продолжаться словами.
  const bare = !wrapped && !quotedName;
  const spacedColon = bare && assign[2] === ":" && assign[3] !== "";
  const spaces = bare && !inUrl && (assign[2] === "=" || assign[2] === ":");
  return { at: wrapped ? NEXT_LINE.lastIndex : end, info, inUrl, quotedName, spacedColon, spaces };
}

// `src/webhook_url.ts:12:5 error …` — место в коде, а не поле с адресом. Только у вебхука и только если дальше конец
// строки, `)`, `,`, `]` с пробелом после них или сообщение компилятора: прочий текст после номера скрывается.
const SOURCE_NAME = /\.[cm]?[jt]sx?$/i;
const LOCATION = /:\d{1,6}(?::\d{1,4})?:?(?=$|[\r\n]|[),\]]{1,3}(?=\s|$)|[^\S\r\n]+(?:-[^\S\r\n]+)?(?:error|warning|warn|info|note)\b)/y;

function isLocation(text: string, run: string, index: number): boolean {
  return SOURCE_NAME.test(run) && keyInfo(run).cls === "webhook" && stickyMatch(LOCATION, text, index + run.length) !== null;
}

function assignmentAt(text: string, run: string, index: number): Assignment | null {
  if (isLocation(text, run, index)) return null;
  const inUrl = index > 0 && "?&#".includes(text[index - 1] as string);
  const info = nameInfo(run, inUrl);
  if (info.cls === "plain" || stickyMatch(REF_LITERAL, text, index) !== null) return null;
  const after = index + run.length;
  const assign = stickyMatch(ASSIGN, text, after);
  // Значение флага — одно слово оболочки: `--token=ab file` не захватывает `file`.
  const flag = run.startsWith("-");
  if (assign !== null) return { ...assigned(text, assign, info, inUrl), ...(flag ? { spaces: false } : {}) };
  if (!flag || stickyMatch(FLAG_GAP, text, after) === null) return null;
  return { at: FLAG_GAP.lastIndex, info, inUrl, quotedName: false, spacedColon: false, spaces: false };
}

// `webhook_url->адрес`: дефис стрелки читается частью имени. Только у вебхука: в коде `token->next` — поле структуры.
// Отдельный проход: он только добавляет к обычным присваиваниям и не заслоняет имя внутри значения.
const ARROW_NAME = /web[_.-]?hook[_.-]?url[\p{L}\p{N}_.-]{0,64}(?=->)/giu;

function arrowSpans(source: Source): Span[] {
  return valueSpansOf(source, ARROW_NAME, (match) => {
    const after = match.index + match[0].length + 2;
    const start = stickyMatch(PADDING, source.text, after) === null ? after : PADDING.lastIndex;
    const span = gluedSpan(source, start, false);
    const value = source.text.slice(span.start, span.end);
    return value === "" || value === ">" || KEPT_IN_TEXT.test(value) ? null : span;
  });
}

// ── Имя вебхука через пробелы: `Webhook URL (prod): …` (P7-08d; пробы T1268 и T1277). ──
const SPACED_NAME = /web(?:[^\S\r\n]|[_.-])*hook(?:[^\S\r\n]|[_.-])*url/giu;
const NAME_TAIL = /[\p{L}\p{N}_.-]{0,64}/uy;
const SEPARATOR = /->|=>|:|=|[\r\n]/g;
const ENDS_WITH_SEPARATOR = /(?:->|=>|:|=)$/;
const PADDING = /[^\S\r\n]*/y;

// Где в тексте мы относительно кавычек. `open` — открывающая кавычка строки, внутри которой позиция, или -1;
// сведения о ней (пара и положение значения) считаются один раз на строку-значение.
interface Quoted {
  at: number;
  open: number;
  known: number;
  close: number;
  value: boolean;
}

function quotedAt(text: string, state: Quoted, to: number): void {
  for (; state.at < to; state.at++) {
    const c = text[state.at] as string;
    if (c === "\\") state.at++;
    else if (c === "\n" || c === "\r") state.open = -1;
    else if (c === '"') state.open = state.open < 0 ? state.at : -1;
  }
  if (state.open < 0 || state.open === state.known) return;
  state.known = state.open;
  state.close = closingQuote(text, state.open, true);
  state.value = isValueString(text, state.open);
}

// Кавычка значения записи, а не кавычка в прозе: перед ней `:` или `=`.
function isValueString(text: string, open: number): boolean {
  let at = open - 1;
  while (at >= 0 && (text[at] === " " || text[at] === "\t")) at--;
  return text[at] === ":" || text[at] === "=";
}

// Начало следующей строки, если значение перенесено на неё: в кавычках или скобках.
function wrappedStart(source: Source, at: number): number | null {
  return stickyMatch(NEXT_LINE, source.text, at) === null ? null : NEXT_LINE.lastIndex;
}

// Апостроф после буквы — не кавычка (`url's`). Поиск не выходит за конец строки, иначе повтор строк — квадрат.
function openerAt(text: string, from: number, to: number): number {
  for (let at = from; at < to; at++) {
    const c = text[at] as string;
    if ('{["`'.includes(c) || (c === "'" && !/[\p{L}\p{N}]/u.test(text[at - 1] ?? ""))) return at;
  }
  return -1;
}

// Кавычки, открытые в строке до `from`: первая такая дальше — закрывающая (`` `webhook url: x` ``), а не открывающая.
function openedBefore(text: string, from: number): Set<string> {
  const open = new Set<string>();
  // Начало строки ищется назад по знаку: `lastIndexOf` при отсутствии `\r` читал бы весь текст на каждой строке.
  let start = from;
  while (start > 0 && text[start - 1] !== "\n" && text[start - 1] !== "\r") start--;
  for (let at = start; at < from; at++) {
    const c = text[at] as string;
    if (c === "\\") at++;
    else if ((c === '"' || c === "`") && !open.delete(c)) open.add(c);
  }
  return open;
}

// Конец значения, открытого в отрезке строки: скобка или кавычка дочитывается до пары и на следующих строках.
function openEnd(source: Source, from: number, line: number): number {
  const { text } = source;
  const closing = openedBefore(text, from);
  let at = from;
  for (;;) {
    const found = openerAt(text, at, line);
    if (found < 0) return Math.max(at, line);
    if (closing.delete(text[found] as string)) at = found + 1;
    else if (QUOTES.includes(text[found] as string)) {
      const close = closingQuote(text, found, true);
      if (close < 0) return Math.max(line, openingQuote(source, found));
      at = close;
    } else at = structureEnd(text, found);
  }
}

// Остаток строки после разделителя, с тем, что в нём открыто, и с перенесённым на следующую строку значением.
/** Пустое значение, пустые кавычки и оставляемое слово не скрываются. */
const keptAsIs = (value: string): boolean => value === "" || value === '""' || value === "''" || KEPT_IN_TEXT.test(value);

function restOfLine(source: Source, after: number): Span | null {
  const { text } = source;
  let start = stickyMatch(PADDING, text, after) === null ? after : PADDING.lastIndex;
  if ("\r\n".includes(text[start] ?? " ")) start = wrappedStart(source, start) ?? start;
  let end = openEnd(source, start, lineEnd(text, start));
  if (ENDS_WITH_SEPARATOR.test(text.slice(start, end).trimEnd())) {
    const next = wrappedStart(source, end);
    if (next !== null) end = openEnd(source, next, lineEnd(text, next));
  }
  end = Math.max(end, lineEnd(text, end));
  return keptAsIs(text.slice(start, end).trimEnd()) ? null : { start, end };
}

// Ключ в кавычках (`"webhook url": …`) — обычное присваивание: соседние поля остаются.
function keySpan(source: Source, end: number): Span | null | undefined {
  const { text } = source;
  const at = stickyMatch(NAME_TAIL, text, end) === null ? end : NAME_TAIL.lastIndex;
  if (!QUOTES.includes(text[at] ?? " ")) return undefined;
  const assign = stickyMatch(ASSIGN, text, at);
  return assign === null ? undefined : valueSpan(source, assigned(text, assign, keyInfo("webhook_url"), false));
}

// Внутри строки-значения имя — проза соседнего поля: разделитель ищется только до конца этой строки.
function stringSpan(source: Source, state: Quoted, separator: RegExpExecArray): Span | null | undefined {
  const { text } = source;
  const { open, close, value } = state;
  if (open < 0 || !value || close < 0) return undefined;
  if (separator.index >= close - 1) return null;
  const after = separator.index + separator[0].length;
  const start = stickyMatch(PADDING, text, after) === null ? after : PADDING.lastIndex;
  const inside = text.slice(start, close - 1).trimEnd();
  return inside === "" || KEPT_IN_TEXT.test(inside) ? null : { start, end: close - 1 };
}

// Разделители, после которых скрывать нечего: вхождения с тем же разделителем тот же хвост не перечитывают, иначе
// повтор имени перед «оставляемым» значением читается квадратично.
interface Empty {
  rest: number;
  inside: string;
}

// Значение одного вхождения имени: ключ в кавычках, строка-значение либо остаток строки.
function spacedSpan(source: Source, state: Quoted, empty: Empty, end: number, separator: RegExpExecArray): Span | null {
  const key = keySpan(source, end);
  if (key !== undefined) return key;
  const where = `${separator.index}:${state.open}`;
  if (empty.inside === where) return null;
  const inside = stringSpan(source, state, separator);
  if (inside === null) empty.inside = where;
  if (inside !== undefined) return inside;
  if (empty.rest === separator.index || "\r\n".includes(separator[0])) return null;
  const rest = restOfLine(source, separator.index + separator[0].length);
  if (rest === null) empty.rest = separator.index;
  return rest;
}

// Каждое вхождение имени с пробелом. Ближайший разделитель и положение в кавычках продолжаются от прошлого вхождения:
// проход линеен по числу слов, вхождений и длине.
function webhookSpacedSpans(source: Source): Span[] {
  const { text } = source;
  const found: Span[] = [];
  const state: Quoted = { at: 0, open: -1, known: -1, close: -1, value: false };
  const empty: Empty = { rest: -1, inside: "" };
  let separator: RegExpExecArray | null = null;
  let covered = 0;
  for (const match of text.matchAll(SPACED_NAME)) {
    if (match.index < covered || !/\s/.test(match[0])) continue;
    const end = match.index + match[0].length;
    if (separator === null || separator.index < end) separator = stickyMatch(SEPARATOR, text, end);
    if (separator === null) break;
    quotedAt(text, state, match.index);
    const value = spacedSpan(source, state, empty, end, separator);
    if (value === null) continue;
    found.push(value);
    covered = value.end;
  }
  return found;
}

function assignmentSpans(source: Source): Span[] {
  const found: Span[] = [];
  let covered = 0;
  for (const run of source.text.matchAll(NAME_RUN)) {
    if (run.index < covered) continue;
    const assignment = assignmentAt(source.text, run[0], run.index);
    const span = assignment === null ? null : valueSpan(source, assignment);
    if (span === null) continue;
    found.push(span);
    covered = span.end;
  }
  return found;
}

// `-u имя:пароль`, `--user имя:пароль`, `-uимя:пароль`, в том числе списком аргументов в тексте.
// `u` может быть последним в группе слитных коротких флагов (`-sSu`). `-U` и `--proxy-user` — та же форма (P7-08c).
const USER_OPTION = "(?:--(?:proxy-)?user(?![\\p{L}\\p{N}_-])|-[A-Za-z0-9#]{0,16}[uU])";
const USER_FLAG = new RegExp(
  "(?<![\\p{L}\\p{N}_-])" + USER_OPTION +
    // Разделитель: запятая списка, `=`, пробелы и перенос строки через `\\`.
    "([\"']?,[^\\S\\r\\n]*|=|(?:[^\\S\\r\\n]|\\\\\\r?\\n)+)?" +
    // Имя ограничено по длине (иначе повтор без двоеточия читается квадратично) и может быть пустым.
    "([\"']?)([\\p{L}\\p{N}_$\\\\][^\\s\"':,=]{0,255})?:(?!\\/\\/)",
  "gu",
);
// `-u 1000:1000` — номера пользователя и группы, а не пароль.
const NUMERIC_ID = /^\d+[,;.)\]}"'`]*$/;

// Кавычка перед именем закрывается после пароля; иначе пароль читается как обычное значение.
function userPassword(source: Source, match: RegExpExecArray): Span {
  const at = match.index + match[0].length;
  const { text } = source;
  const [, , opened, name = ""] = match;
  if (opened === "" || QUOTES.includes(text[at] ?? " ")) return gluedSpan(source, at, false);
  const quote = at - name.length - 2;
  const close = closingQuote(text, quote, true);
  return { start: at, end: close < 0 ? lineEnd(text, at) : close - 1 };
}

function userSpans(source: Source): Span[] {
  return valueSpansOf(source, USER_FLAG, (match) => {
    // Без разделителя и без имени это не флаг с паролем, а слово вроде `-menu:item`.
    if (match[1] === undefined && match[3] === undefined) return null;
    const span = userPassword(source, match);
    const value = source.text.slice(span.start, span.end);
    return value === "" || NUMERIC_ID.test(value) || KEPT_IN_TEXT.test(value) ? null : span;
  });
}

// Совпадение, чьё значение начинается в уже вымаранном, пропускается: проход остаётся линейным.
function valueSpansOf(source: Source, pattern: RegExp, value: (match: RegExpExecArray) => Span | null): Span[] {
  const found: Span[] = [];
  let covered = 0;
  for (const match of source.text.matchAll(pattern)) {
    if (match.index + match[0].length < covered) continue;
    const span = value(match);
    if (span === null) continue;
    found.push(span);
    covered = span.end;
  }
  return found;
}

// ── «Имя значение» через пробел — только в трёх известных формах (P7-08c, D330). ──

// netrc: запись начинается в начале строки с `machine <узел с точкой | localhost>` или `default`. Начало строки —
// только после `\r`/`\n`: с флагом `m` им были бы U+2028 и U+2029, и повтор такого знака читался бы квадратично.
const NETRC_ENTRY = /(?<![^\r\n])[^\S\r\n]*(?:machine\s+(?:localhost|[^\s.]*\.\S*)|default)(?=\s)/g;
const NETRC_KEYS: readonly string[] = ["login", "password", "account", "macdef"];
const NETRC_WORD = /(\s+)(\S+)/y;

interface NetrcWord extends Span {
  text: string;
  // Слово начинает строку: `machine` и `default` там открывают следующую запись.
  first: boolean;
}

function netrcWord(source: Source, at: number): NetrcWord | null {
  const match = stickyMatch(NETRC_WORD, source.text, at);
  if (match === null) return null;
  const [all, gap = "", text = ""] = match;
  return { start: at + gap.length, end: at + all.length, text, first: /[\r\n]/.test(gap) };
}

// Значение — одно слово; в кавычках читается до парной кавычки на той же строке.
function netrcValue(source: Source, word: NetrcWord): Span {
  const close = word.text.startsWith('"') ? closingQuote(source.text, word.start, true) : -1;
  return close < 0 ? { start: word.start, end: word.end } : { start: word.start + 1, end: close - 1 };
}

const COMMENTED = /(?<![\p{L}\p{N}_])password[^\S\r\n]+(\S+)/gu;

// В пропускаемом комментарии `password значение` всё равно скрывается: строка записи могла быть закомментирована
// посередине (`login # password V`, P7-08d, D470).
function commented(source: Source, word: NetrcWord, found: Span[]): number {
  const end = lineEnd(source.text, word.start);
  for (const match of source.text.slice(word.start, end).matchAll(COMMENTED)) {
    const stop = word.start + match.index + match[0].length;
    const value = { start: stop - (match[1] as string).length, end: stop };
    if (isOpen(source, value)) found.push(value);
  }
  return end;
}

// Комментарий netrc — от `#` до конца строки; запись он не обрывает и остаётся на месте.
function keyWord(source: Source, at: number, found: Span[]): NetrcWord | null {
  let word = netrcWord(source, at);
  while (word !== null && word.text.startsWith("#")) word = netrcWord(source, commented(source, word, found));
  return word !== null && NETRC_KEYS.includes(word.text) ? word : null;
}

// Перед значением пропускаются строки-комментарии и одинокий `#`; `#слово` на строке самого имени — значение.
// Первое слово пропущенной строки, если это не сам `#`, может быть паролем: оно попадает в `doubtful`.
function valueWord(source: Source, at: number, doubtful: Span[], found: Span[]): NetrcWord | null {
  let word = netrcWord(source, at);
  while (word !== null && (word.text === "#" || (word.first && word.text.startsWith("#")))) {
    if (word.text !== "#") doubtful.push(word);
    word = netrcWord(source, commented(source, word, found));
  }
  return word;
}

// Значение, которое ещё ничем не заменено.
function isOpen(source: Source, value: Span): boolean {
  return value.end > value.start && !DONE_VALUE.test(source.text.slice(value.start, value.end));
}

// `machine` и `default` в начале строки — следующая запись.
function opensEntry(word: NetrcWord): boolean {
  return word.first && (word.text === "machine" || word.text === "default");
}

// Ключевое слово на месте значения — не значение, а следующий ключ: после пропущенного комментария; в начале новой
// строки (значение пустое); `password` после `login` или `account`. Иначе это значение (`password login`).
function isNextKey(key: NetrcWord, word: NetrcWord, skipped: boolean, strict: boolean): boolean {
  if (!NETRC_KEYS.includes(word.text)) return false;
  return skipped || (strict && (word.first || (key.text !== "password" && word.text === "password")));
}

// Одна пара «ключевое слово, значение»: откуда читать следующую, или null в конце записи.
function netrcPair(source: Source, at: number, found: Span[], strict: boolean): number | null {
  const key = keyWord(source, at, found);
  if (key === null) return null;
  const secrets = key.text === "password" ? found : [];
  const doubtful: Span[] = [];
  const word = valueWord(source, key.end, doubtful, found);
  // Добавлять циклом: распаковка в аргументы переполняет стек на сотне тысяч строк.
  for (const span of doubtful) secrets.push(span);
  if (word === null || opensEntry(word)) return null;
  if (isNextKey(key, word, word.start !== netrcWord(source, key.end)?.start, strict)) return word.start - 1;
  const value = netrcValue(source, word);
  if (isOpen(source, value)) secrets.push(value);
  return value.end === word.end ? word.end : value.end + 1;
}

// Запись — подряд идущие пары.
function netrcPairs(source: Source, from: number, found: Span[], strict: boolean): void {
  let at: number | null = from;
  while (at !== null) at = netrcPair(source, at, found, strict);
}

const NETRC_WORDS: readonly string[] = [...NETRC_KEYS, "machine", "default"];

// Запись читается двумя способами, и скрывается найденное обоими: прежний (ключевое слово — значение, если перед ним
// не было комментария) не даёт новому открыть скрытое раньше; из прежнего не берутся сами ключевые слова.
function netrcSpans(source: Source): Span[] {
  const found: Span[] = [];
  const earlier: Span[] = [];
  for (const entry of source.text.matchAll(NETRC_ENTRY)) {
    netrcPairs(source, entry.index + entry[0].length, found, true);
    netrcPairs(source, entry.index + entry[0].length, earlier, false);
  }
  for (const span of earlier) if (!NETRC_WORDS.includes(source.text.slice(span.start, span.end))) found.push(span);
  return found;
}

// `aws configure set <секрет> значение`, `npm config set …:_authToken значение` — в строке и в списке аргументов.
const WORD_GAP = `(?:[^\\S\\r\\n]|["',]|\\\\\\r?\\n)+`;
// До восьми опций перед каждым словом команды; значение опции — не слово самой команды. Дефисы и имя разделены
// однозначно (`(?!-)`): иначе `--a` читался бы двумя способами, а восемь опций в трёх группах — 2^24 способами.
const OPTIONS = `(?:${WORD_GAP}-{1,2}(?!-)[\\w-]+(?:(?:=|${WORD_GAP})(?!(?:configure|config|set)(?![\\w-]))[^\\s"',-][^\\s"',]*)?){0,8}`;
const AWS_NAME = "(?:[\\w-]{1,64}\\.){0,4}aws_(?:secret_access_key|session_token)";
const NPM_NAME = "(?:[^\\s\"'=,]{0,256}:)?_authToken";
// Последний разделитель не съедает кавычку самого значения.
const VALUE_GAP = `["']?(?:[^\\S\\r\\n]|[,=]|\\\\\\r?\\n)+(?!--)`;

function commandPattern(program: string, verbs: readonly string[], name: string): RegExp {
  const words = verbs.map((verb) => `${OPTIONS}${WORD_GAP}${verb}`).join("");
  return new RegExp(`(?<![\\p{L}\\p{N}_-])${program}${words}${OPTIONS}${WORD_GAP}${name}${VALUE_GAP}`, "gu");
}

const COMMANDS: readonly RegExp[] = [
  commandPattern("aws", ["configure", "set"], AWS_NAME),
  commandPattern("npm", ["config", "set"], NPM_NAME),
];

function commandSpans(source: Source): Span[] {
  return COMMANDS.flatMap((pattern) =>
    valueSpansOf(source, pattern, (match) => {
      const span = gluedSpan(source, match.index + match[0].length, false);
      const value = source.text.slice(span.start, span.end);
      return value === "" || DONE_VALUE.test(value) ? null : span;
    }),
  );
}

// `{"name": "API_KEY", "value": …}` и `["X-Api-Key", "…"]` внутри текста.
const PAIR = /(?<![\p{L}\p{N}_])(["']?)(?:name|key|header|field|k)\1[^\S\r\n]*:[^\S\r\n]*(["'])([^"'\r\n\s]{1,64})\2\s*,\s*(["']?)(?:values|value|val|v|content|old|new)\4[^\S\r\n]*:\s*/gu;
const LISTED = /(["'])([^"'\r\n\s=:]{1,64})\1[^\S\r\n]*,\s*(?=["'])/g;
const IS_NAME = /[^\S\r\n]*:/y;

function valueAfter(source: Source, at: number, info: KeyInfo): Span | null {
  return valueSpan(source, { at, info, inUrl: false, quotedName: true, spacedColon: false, spaces: false });
}

function pairSpans(source: Source): Span[] {
  return valueSpansOf(source, PAIR, (m) => {
    const info = keyInfo(m[3] as string);
    return info.cls === "plain" ? null : valueAfter(source, m.index + m[0].length, info);
  });
}

// `seed` — имя поля, а не заголовок: следующий элемент списка (`["seed", "data"]`) не его значение.
const NOT_HEADER = /^seeds?$/i;

function listedSpans(source: Source): Span[] {
  return valueSpansOf(source, LISTED, (m) => {
    const name = m[2] as string;
    const info = keyInfo(name);
    if (info.cls === "plain" || info.cls === "counter" || NOT_HEADER.test(name)) return null;
    const span = valueAfter(source, m.index + m[0].length, info);
    // Следующая строка в кавычках может быть именем поля, а не значением.
    return span === null || stickyMatch(IS_NAME, source.text, span.end + 1) !== null ? null : span;
  });
}

// `хост:порт` перед `/`: тогда `@` дальше принадлежит пути, а не учётным данным.
function isHost(authority: string): boolean {
  const colon = authority.lastIndexOf(":");
  if (colon < 0) return true;
  const host = authority.slice(0, colon);
  return /^\d*$/.test(authority.slice(colon + 1)) && (host === "localhost" || host.startsWith("[") || host.includes("."));
}

// Пароль может содержать `/`, `#`, `?`, `@`: учётные данные — до последней `@` перед пробелом или кавычкой.
function userinfoOf(run: string): string {
  const at = run.lastIndexOf("@");
  const authority = run.split(/[/?#]/, 1)[0] as string;
  if (at < 0 || (!authority.includes("@") && isHost(authority))) return "";
  const info = run.slice(0, at);
  return info === REDACTED || info === "git" ? "" : info;
}

function userinfoSpans(text: string): Span[] {
  return [...text.matchAll(/:\/\//g)].flatMap((m) => {
    const start = m.index + 3;
    const info = userinfoOf(text.slice(start, searchFrom(/[\s"'<>\\]|:\/\//g, text, start)));
    return info === "" ? [] : [{ start, end: start + info.length }];
  });
}

const SCHEME_TOKEN = /\b(?:Bearer[ \t]+([A-Za-z0-9._~+/=-]{6,})|Basic[ \t]+([A-Za-z0-9+/]{16,}={0,2}))/gi;
// `Bearer authentication` — обычные слова, а не токен.
const PLAIN_WORDS = /^[A-Z]?[a-z]+(?:[/-][a-z]+)*\.?$/;

function schemeSpans(text: string): Span[] {
  return [...text.matchAll(SCHEME_TOKEN)].flatMap((m) => {
    const token = (m[1] ?? m[2]) as string;
    const end = m.index + m[0].length;
    return PLAIN_WORDS.test(token) ? [] : [{ start: end - token.length, end }];
  });
}

function patternSpans(text: string): Span[] {
  const source: Source = { text, unterminated: new Map() };
  return [...assignmentSpans(source), ...pairSpans(source), ...listedSpans(source), ...userSpans(source), ...netrcSpans(source), ...commandSpans(source), ...webhookSpacedSpans(source), ...arrowSpans(source), ...userinfoSpans(text), ...schemeSpans(text)];
}

// ── Текст, argv, URL. ──

// Одно и то же место видно в нескольких представлениях: большой список склеивается по ходу обхода.
const COMPACT_AT = 4096;

interface Found {
  // Что скрывает этот проход.
  found: Span[];
  // Разорванные токены: только добавляются к скрытому и разбор следующих проходов не меняют — иначе проглоченное
  // ими имя поля открыло бы то, что скрывалось по этому имени.
  split: Span[];
  // Найден ли секрет по форме в самом тексте.
  tokens: boolean;
}

// Один проход по всем представлениям: что скрыть.
function passSpans(text: string, forms: readonly string[], refs: readonly string[]): Found {
  const shields = protectedSpans(text, refs);
  // Уже поставленные ссылки шаблоны не разрывают (`Bearer credential_ref:k1`); без ссылок список пуст.
  const kept = refs.length === 0 ? [] : shields;
  let found: Span[] = [];
  const split: Span[] = [];
  let tokens = false;
  eachView(text, (view) => {
    const mapped = (spans: readonly Span[]): Span[] => unprotected(spans.map((s) => view.source(s.start, s.end)), kept);
    for (const span of unprotected(valueSpans(view, forms), shields)) found.push(span);
    const formats = wholeSpans(view.text);
    tokens ||= formats.length > 0;
    for (const spans of [formats, patternSpans(view.text)]) for (const span of mapped(spans)) found.push(span);
    for (const span of mapped(splitSpans(view.text))) split.push(span);
    // Имя в раскраске (P7-08b): шаблоны читают и текст без управляющих последовательностей; найденное только добавляется.
    const bare = cutView(view, SEQUENCE);
    if (bare !== null) for (const span of unprotected(patternSpans(bare.text).map((s) => bare.source(s.start, s.end)), kept)) split.push(span);
    if (found.length > COMPACT_AT) found = clusters(found).map(({ start, end }) => ({ start, end }));
  });
  return { found, split, tokens };
}

// Отметка на месте токена меняет разбор соседнего поля (`sk-…password:` перестаёт быть именем), поэтому после
// замены токена проход повторяется, пока результат меняется. Если он не сошёлся, вымарывается всё.
const MAX_PASSES = 6;

// `forced` — заранее известное опасное место (пароль флага `-u`). Скрытое всеми проходами переводится в позиции
// исходного текста; при `entries` известное значение в нём — ссылкой, остальное — отметкой (P7-08d).
function cleaned(text: string, forms: readonly string[], entries: readonly SecretEntry[], forced: readonly Span[]): string {
  const refs = entries.map((entry) => entry.ref);
  const hidden: Span[] = [];
  let view = textView(text);
  const record = (spans: readonly Span[]): void => {
    for (const { start, end } of clusters(spans)) hidden.push(view.source(start, end));
  };
  const hide = (spans: readonly Span[]): void => {
    record(spans);
    view = markedView(view, spans);
  };
  if (forced.length > 0) hide(forced);
  const first = passSpans(view.text, forms, refs);
  record(first.split);
  hide(first.found);
  let settled = !first.tokens;
  for (let pass = 1; !settled && pass < MAX_PASSES; pass++) {
    const { found } = passSpans(view.text, forms, refs);
    settled = splice(view.text, found, () => REDACTED) === view.text;
    if (!settled) hide(found);
  }
  if (!settled) return REDACTED;
  if (entries.length > 0) return replaceValues(text, entries, hidden);
  return first.split.length === 0 ? view.text : splice(text, hidden, () => REDACTED);
}

const redactWith = (text: string, forms: readonly string[], entries: readonly SecretEntry[] = [], forced: readonly Span[] = []): string =>
  guarded(() => cleaned(text, forms, entries, forced), () => REDACTED);

const allForms = (values: readonly string[]): string[] => [...new Set(values.flatMap(needles))];

export function redactText(text: string, values: readonly string[]): string {
  return guarded(() => redactWith(text, allForms(values)), () => REDACTED);
}

// Значение отдельным элементом после флага: `["--password", значение]`.
function flaggedClass(previous: unknown): KeyClass {
  if (typeof previous !== "string" || !previous.startsWith("-") || previous.includes("=")) return "plain";
  return keyInfo(previous).cls;
}

// Значение под опасным именем: известные значения — ссылками, всё прочее — отметкой. Без списка (и для не-строк) —
// просто отметка.
function hidden(value: unknown, entries: readonly SecretEntry[]): string {
  if (typeof value !== "string" || entries.length === 0) return REDACTED;
  return replaceValues(value, entries, [{ start: 0, end: value.length }]);
}

// `["-u", "имя:пароль"]`: после двоеточия — пароль, если это не номер группы.
const USER_ARGUMENT = new RegExp(`^${USER_OPTION}$`, "u");
const USER_VALUE = /^([^:+][^:]*:|:)(?!\d+$|\/\/)[\s\S]+$/;

function userSecret(previous: unknown, item: unknown): Span[] {
  const flagged = typeof previous === "string" && USER_ARGUMENT.test(previous);
  if (!flagged || typeof item !== "string") return [];
  const named = USER_VALUE.exec(item)?.[1];
  return named === undefined ? [] : [{ start: named.length, end: item.length }];
}

const AWS_ARGUMENT = new RegExp(`^${AWS_NAME}$`);
const NPM_ARGUMENT = new RegExp(`^${NPM_NAME}$`);

// Какие элементы списка — значение секрета команды: имя стоит после `set`, у команды есть `configure` или `config`.
function commandSecrets(items: readonly unknown[]): (at: number) => boolean {
  const set = items.indexOf("set");
  const name = items.includes("configure") ? AWS_ARGUMENT : items.includes("config") ? NPM_ARGUMENT : null;
  return (at) => {
    const previous = items[at - 1];
    return name !== null && set >= 0 && at > set + 1 && typeof previous === "string" && name.test(previous);
  };
}

function cleanedArgv(argv: readonly string[], values: readonly string[]): string[] {
  const forms = allForms(values);
  const secret = commandSecrets(argv);
  return argv.map((arg, i) => {
    const cls = secret(i) ? "secret" : flaggedClass(argv[i - 1]);
    return mayKeep(cls, arg) ? redactWith(arg, forms, [], userSecret(argv[i - 1], arg)) : REDACTED;
  });
}

export function redactArgv(argv: readonly string[], values: readonly string[]): string[] {
  return guarded(() => cleanedArgv(argv, values), () => [REDACTED]);
}

export function redactUrl(url: string, values: readonly string[]): string {
  return redactText(url, values);
}

// ── Запись и экспорт. ──

interface Walk {
  // Известные значения, заменяемые ссылками (подготовка записи, P7-08d); пусто — прежнее вымарывание отметкой.
  entries: readonly SecretEntry[];
  forms: readonly string[];
  open: Set<object>;
  done: Map<object, unknown>;
  depth: number;
}

function read(source: object, key: string): unknown {
  try {
    return (source as Record<string, unknown>)[key];
  } catch {
    return REDACTED;
  }
}

// `{name: "x-api-key", value: …}`, `{field: "password", old: …, new: …}`: значение задаётся соседним полем.
const NAME_FIELDS: readonly string[] = ["name", "key", "header", "k", "field"];
const VALUE_FIELDS: readonly string[] = ["value", "values", "val", "v", "content", "old", "new"];
const FIELD_NAME = /^[^\s=:]{1,64}$/;

function namedClass(name: unknown): KeyClass {
  return typeof name === "string" && FIELD_NAME.test(name) ? keyInfo(name).cls : "plain";
}

function pairClass(entries: ReadonlyArray<readonly [string, unknown]>): KeyClass {
  const named = entries.find(([key, v]) => NAME_FIELDS.includes(key) && typeof v === "string");
  return namedClass(named?.[1]);
}

// Под каким именем ещё лежит значение: пара «имя — значение» или `Buffer.toJSON()`.
function fieldClass(entries: ReadonlyArray<readonly [string, unknown]>): (key: string) => KeyClass {
  const paired = pairClass(entries);
  const buffer = entries.some(([key, v]) => key === "type" && v === "Buffer");
  return (key) => {
    if (buffer && key === "data") return "secret";
    return VALUE_FIELDS.includes(key) ? paired : "plain";
  };
}

const redactString = (text: string, walk: Walk, forced: readonly Span[] = []): string => redactWith(text, walk.forms, walk.entries, forced);

function redactEntries(entries: ReadonlyArray<readonly [string, unknown]>, walk: Walk): Record<string, unknown> {
  const extra = fieldClass(entries);
  const used = new Map<string, number>();
  const out = entries.map(([key, value]): [string, unknown] => {
    const keep = mayKeep(keyInfo(key).cls, value) && mayKeep(extra(key), value);
    const name = redactString(key, walk);
    const seen = (used.get(name) ?? 0) + 1;
    used.set(name, seen);
    return [seen === 1 ? name : `${name} (${seen})`, keep ? redactValue(value, walk) : hidden(value, walk.entries)];
  });
  return Object.fromEntries(out);
}

// Плоский список заголовков (`rawHeaders`), кортеж или argv: значение идёт за именем.
function followingClass(previous: unknown): KeyClass {
  if (typeof previous === "string" && NOT_HEADER.test(previous)) return "plain";
  const cls = namedClass(previous);
  return cls === "counter" ? flaggedClass(previous) : cls;
}

function redactList(items: readonly unknown[], walk: Walk): unknown[] {
  const secret = commandSecrets(items);
  return items.map((item, i) => {
    const cls = secret(i) ? "secret" : followingClass(items[i - 1]);
    if (!mayKeep(cls, item)) return hidden(item, walk.entries);
    const password = userSecret(items[i - 1], item);
    return password.length > 0 ? redactString(item as string, walk, password) : redactValue(item, walk);
  });
}

function errorEntries(error: Error, walk: Walk): Record<string, unknown> {
  const keys = new Set(["name", "message", "stack", "cause", "errors", ...Object.keys(error)]);
  const entries = [...keys].map((key) => [key, read(error, key)] as const).filter(([, v]) => v !== undefined);
  return redactEntries(entries, walk);
}

function redactCollection(source: object, walk: Walk): unknown {
  if (Array.isArray(source)) return redactList(source, walk);
  if (source instanceof Set) return redactList([...source], walk);
  if (source instanceof Map) return redactEntries([...source].map(([k, v]) => [String(k), v] as const), walk);
  if (source instanceof Error) return errorEntries(source, walk);
  const toJSON = read(source, "toJSON");
  if (typeof toJSON === "function") return redactValue(toJSON.call(source), walk);
  return redactEntries(Object.keys(source).map((key) => [key, read(source, key)] as const), walk);
}

function redactObject(source: object, walk: Walk): unknown {
  // Двоичные данные не разбираются: ни байтов, ни длины.
  if (ArrayBuffer.isView(source) || source instanceof ArrayBuffer) return REDACTED;
  if (source instanceof Date) return Number.isNaN(source.getTime()) ? null : source.toISOString();
  if (walk.open.has(source)) return "[circular]";
  if (walk.done.has(source)) return walk.done.get(source);
  if (walk.depth >= MAX_DEPTH) return REDACTED;
  walk.open.add(source);
  walk.depth++;
  let out: unknown;
  try {
    out = redactCollection(source, walk);
  } catch {
    out = REDACTED;
  }
  walk.depth--;
  walk.open.delete(source);
  walk.done.set(source, out);
  return out;
}

function redactValue(value: unknown, walk: Walk): unknown {
  if (typeof value === "string") return redactString(value, walk);
  if (typeof value === "number" || typeof value === "bigint") {
    return walk.forms.some((form) => String(value).includes(form)) ? REDACTED : value;
  }
  if (typeof value === "function" || typeof value === "symbol") return REDACTED;
  return value !== null && typeof value === "object" ? redactObject(value, walk) : value;
}

/** То же, что `redactRecord`, но известное значение — ссылкой, а остаток скрываемого вокруг него — отметкой. */
export function redactPrepared(record: unknown, entries: readonly SecretEntry[]): unknown {
  const clean = (): unknown => {
    const forms = allForms(entries.map((entry) => entry.value));
    return redactValue(record, { forms, entries, open: new Set(), done: new Map(), depth: 0 });
  };
  return guarded(clean, () => REDACTED);
}

/** Копия записи для журнала и экспорта; исходная не меняется, исключений нет. */
export function redactRecord(record: unknown, values: readonly string[]): unknown {
  const clean = (): unknown => redactValue(record, { forms: allForms(values), entries: [], open: new Set(), done: new Map(), depth: 0 });
  return guarded(clean, () => REDACTED);
}
