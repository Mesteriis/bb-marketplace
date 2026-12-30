// Адаптер загрузки и вызова Rust-ядра (ADR-0013 §2–§5, ABI v1; PR-01). ЕДИНСТВЕННОЕ место, которое читает артефакт
// `native/imperium-core.wasm` и обращается к WebAssembly: остальные слои получают ядро только через порт.
//
// Порядок старта (§4): найти артефакт → сверить sha256 и `core_version` с файлами рядом → отвергнуть модуль с импортами
// или лишними экспортами → проверить `imperium_abi_version` → самотест `core_info`. Любой сбой → `failed`.
// Вызов (§3): запрос — канонический UTF-8 JSON `{abi, schema, op, payload}`; ID и время — строками, целые счётчики — числа
// не больше 2^53−1; память выделяет и освобождает модуль, хост копирует ответ и вызывает `imperium_free` ровно один раз.
// Сбой ядра (§5): trap/паника → `failed`; новые вызовы дают `core_unavailable` без повторной загрузки и без запасной
// реализации. Секретов, ссылок на объекты SDK и исполняемых команд в конверте нет (запрещённые ключи — с обеих сторон).
import { z } from "zod";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { StrictJsonError, strictEncode, strictParse } from "./strict-json.ts";

export const RUST_CORE_ABI = 1;
export const RUST_CORE_SCHEMA = 1;
/** Лимит ABI на вход и выход, байт (ADR-0013 §3). */
export const RUST_CORE_LIMIT = 16 * 1024 * 1024;
/** Имя поставляемого артефакта в каталоге `native/` (рядом `.sha256` и `BUILD-INFO.json`). */
export const RUST_CORE_ARTIFACT = "imperium-core.wasm";
/** Выше этого размера файл не читается как артефакт. */
const MAX_ARTIFACT_BYTES = 8 * 1024 * 1024;

/** Ключи, которых в конверте быть не должно. Список общий с Rust (`FORBIDDEN_KEYS` в `dispatch.rs`). */
export const RUST_CORE_FORBIDDEN_KEYS: readonly string[] = [
  "secret", "secrets", "token", "password", "passphrase", "api_key", "apikey", "authorization", "credential",
  "credentials", "private_key", "sdk", "exec", "argv", "shell", "script", "command",
];

const REQUIRED_EXPORTS = ["memory", "imperium_abi_version", "imperium_alloc", "imperium_free", "imperium_call"] as const;
/** Порог пересоздания экземпляра (ADR-0013 §3, S-03): память wasm не возвращается, поэтому раздутый экземпляр заменяется. */
export const RUST_CORE_RECYCLE_BYTES = 64 * 1024 * 1024;
/**
 * Операции, которые разбирают тексты измеряемого репозитория (ADR-0013 §5, D314). Трап на них — штатный отказ операции:
 * экземпляр пересоздаётся, ядро остаётся `ready`. Список — константа адаптера; расширять его можно только правкой ADR.
 */
const RUST_CORE_SOURCE_OPS: readonly string[] = Object.freeze(["quality_measure_file", "quality_diff_file", "quality_imports_file"]);
const STATUS = { ok: 0, limit: 1, noMemory: 2, failed: 3, badAddress: 4, encodeFailed: 5 } as const;

export type RustCoreErrorCode =
  | "core_unavailable"
  | "core_source_trap"
  | "core_artifact_missing"
  | "core_artifact_mismatch"
  | "core_load_failed"
  | "core_response_invalid"
  | "core_call_failed"
  | "invalid_request"
  | "forbidden_key"
  | "limit_exceeded"
  | "unsupported_abi"
  | "unsupported_schema"
  | "unsupported_op"
  | "unsupported_value"
  | (string & {}); // коды операций ядра (`invalid_payload`, `invalid_json`, …) приходят как есть

export type RustJson = null | boolean | number | string | readonly RustJson[] | { readonly [key: string]: RustJson };

/** Ошибка адаптера: `code` — устойчивый код; `params` — безопасные подробности без содержимого запроса. */
export class RustCoreError extends Error {
  readonly code: RustCoreErrorCode;
  readonly params: Readonly<Record<string, RustJson>>;
  constructor(code: RustCoreErrorCode, detail?: string, params: Readonly<Record<string, RustJson>> = {}) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "RustCoreError";
    this.code = code;
    this.params = params;
  }
}

export type RustCoreState = "not_started" | "ready" | "failed";

export interface RustCoreDiagnostics {
  readonly state: RustCoreState;
  /** Сколько экземпляров модуля создано за время жизни адаптера (старт, перезапуск, пересоздание). */
  readonly instances: number;
  /** Сколько раз экземпляр пересоздан из-за раздутой памяти (> 64 МиБ). */
  readonly instanceRecycles: number;
  /** Сколько трапов на операциях разбора исходников изолированы пересозданием экземпляра (`core_source_trap`). */
  readonly sourceTraps: number;
  /** Размер линейной памяти текущего экземпляра, байт (0 — экземпляра нет). */
  readonly memoryBytes: number;
  /** Причина `failed` (текст без данных запроса). */
  readonly failure: string | null;
  readonly artifactPath: string | null;
  readonly sha256: string | null;
  readonly coreVersion: string | null;
  readonly calls: number;
}

export interface RustCoreOptions {
  /** `import.meta.url` вызывающего модуля (для поиска `native/`); по умолчанию — этот файл. */
  readonly moduleUrl?: string;
  /** Явный путь к артефакту (тесты). `.sha256` и `BUILD-INFO.json` ищутся рядом. */
  readonly artifactPath?: string;
  /** Лимит входа и выхода, байт; по умолчанию 16 МиБ. Модуль проверяет свой лимит независимо. */
  readonly limit?: number;
  /** Подмена чтения файлов (тесты). */
  readonly readFile?: (path: string) => Uint8Array;
  /** Подмена проверки существования файла (тесты). */
  readonly exists?: (path: string) => boolean;
  /** Обёртка над экспортами экземпляра (тесты: счётчики, подмена ответа). */
  readonly wrapExports?: (exports: RustCoreExports) => RustCoreExports;
}

export interface RustCoreExports {
  readonly memory: WebAssembly.Memory;
  readonly imperium_abi_version: () => number;
  readonly imperium_alloc: (len: number) => number;
  readonly imperium_free: (ptr: number, len: number) => void;
  readonly imperium_call: (inPtr: number, inLen: number, outPtrPtr: number, outLenPtr: number) => number;
}

export interface RustCore {
  /** Загрузить и проверить артефакт. Повторный вызов — явная перезагрузка (ядро в `failed` само не перезагружается). */
  start(): Promise<void>;
  /**
   * Синхронный вызов операции. Бросает `RustCoreError`; результат — значение `result` ответа.
   * `version` задаёт abi/schema запроса — только для проверок совместимости; штатный вызов его не передаёт.
   */
  call(op: string, payload?: RustJson, version?: { readonly abi: number; readonly schema: number }): RustJson;
  state(): RustCoreState;
  diagnostics(): RustCoreDiagnostics;
  /**
   * Завершить жизнь обёртки (ADR-0013 §5.1): синхронно и идемпотентно. Ссылки на экземпляр и модуль снимаются, дальше
   * `call` и `start` (в том числе уже начатый) отвечают `core_unavailable`. Для новой загрузки создаётся новая обёртка.
   */
  dispose(): void;
}

const encoder = new TextEncoder();
// `ignoreBOM: true` оставляет BOM в тексте (по умолчанию декодер молча его срезает и принял бы ввод, который ADR отвергает).
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const isForbidden = (key: string): boolean => RUST_CORE_FORBIDDEN_KEYS.includes(key.toLowerCase().replaceAll("-", "_"));
/** Запрос проверяется до отправки: закрытая грамматика ABI (`strictEncode`) и запрещённые ключи. */
function encodeRequest(value: unknown): Uint8Array {
  let bytes: Uint8Array;
  try {
    bytes = strictEncode(value, Number.MAX_SAFE_INTEGER);
  } catch (error) {
    if (error instanceof StrictJsonError) throw new RustCoreError("invalid_request", error.message, { reason: error.code });
    throw error;
  }
  // Значение уже проверено (глубина ≤ 64, нет циклов, аксессоров и дыр): обход безопасен.
  const bad = firstForbiddenKey(value);
  if (bad !== null) throw new RustCoreError("forbidden_key", bad);
  return bytes;
}

/** Первый запрещённый ключ (итеративно, без spread: массивы и объекты бывают очень большими). */
function firstForbiddenKey(value: unknown): string | null {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const item = stack.pop();
    if (Array.isArray(item)) {
      for (const child of item) stack.push(child);
    } else if (item !== null && typeof item === "object") {
      for (const key of Object.keys(item)) {
        if (isForbidden(key)) return key;
        stack.push((item as Record<string, unknown>)[key]);
      }
    }
  }
  return null;
}

function hasForbiddenKey(value: unknown): boolean {
  return firstForbiddenKey(value) !== null;
}

/** На уровне транспорта штатен только отказ до выполнения по размеру входа (включая статус 1). */
function breaksCore(error: RustCoreError): boolean {
  return error.code !== "limit_exceeded" || error.params.direction !== "input";
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const invalidResponse = (reason: string): RustCoreError => new RustCoreError("core_response_invalid", reason);

/**
 * Строгий разбор ответа ядра (ADR-0013 §3а): грамматика и 16 кодов `strictParse`, затем запись должна быть КАНОНИЧЕСКОЙ
 * (равна собственной JCS-записи). Любой сбой — `core_response_invalid`: и ошибка грамматики, и неожиданное
 * `RangeError`/`TypeError` при разборе очень большого ответа.
 */
export function parseStrictJson(bytes: Uint8Array, limit: number = RUST_CORE_LIMIT): unknown {
  try {
    const value = strictParse(bytes, limit);
    if (!Buffer.from(strictEncode(value, limit)).equals(Buffer.from(bytes))) throw invalidResponse("запись не канонична (пробелы, порядок ключей или экранирование)");
    return value;
  } catch (error) {
    if (error instanceof RustCoreError) throw error;
    if (error instanceof StrictJsonError) throw invalidResponse(`${error.code} на байте ${error.offset}`);
    throw invalidResponse(`разбор ответа не удался: ${error instanceof Error ? error.name : "ошибка"}`);
  }
}

/** Проверка ответа: строгий разбор, форма конверта, запрещённые ключи. */
function parseResponse(bytes: Uint8Array): { ok: true; result: RustJson } | { ok: false; code: string; params: Record<string, RustJson> } {
  const parsed = parseStrictJson(bytes);
  try {
    return interpretResponse(parsed);
  } catch (error) {
    if (error instanceof RustCoreError) throw error;
    throw invalidResponse(`разбор ответа не удался: ${error instanceof Error ? error.name : "ошибка"}`);
  }
}

function interpretResponse(parsed: unknown): { ok: true; result: RustJson } | { ok: false; code: string; params: Record<string, RustJson> } {
  const invalid = (reason: string): never => {
    throw invalidResponse(reason);
  };
  if (!isPlain(parsed)) return invalid("ответ не объект");
  if (parsed.abi !== RUST_CORE_ABI) return invalid("abi ответа не совпадает");
  if (parsed.schema !== RUST_CORE_SCHEMA) return invalid("schema ответа не совпадает");
  if (typeof parsed.ok !== "boolean") return invalid("нет поля ok");
  if (hasForbiddenKey(parsed)) return invalid("запрещённый ключ в ответе");
  const keys = Object.keys(parsed).sort().join(",");
  if (parsed.ok) {
    if (keys !== "abi,ok,result,schema") return invalid("ok без result или лишние поля");
    return { ok: true, result: parsed.result as RustJson };
  }
  if (keys !== "abi,error,ok,schema") return invalid("ключи ответа с ошибкой");
  return interpretFailure(parsed.error);
}

function interpretFailure(error: unknown): { ok: false; code: string; params: Record<string, RustJson> } {
  if (!isPlain(error)) throw invalidResponse("ok:false без error или лишние поля");
  if (Object.keys(error).sort().join(",") !== "code,message_key,params") throw invalidResponse("форма error");
  if (typeof error.code !== "string" || !/^[a-z][a-z0-9_]*$/.test(error.code)) throw invalidResponse("error.code");
  if (typeof error.message_key !== "string" || !isPlain(error.params)) throw invalidResponse("error.message_key/params");
  // Коды адаптера (`core_*`) модуль выдавать не вправе: иначе ошибка модуля сошла бы за состояние самого адаптера (M-04).
  if (error.code.startsWith("core_")) throw invalidResponse("модуль вернул код адаптера");
  checkLimitDirection(error.code, error.params);
  return { ok: false, code: error.code, params: error.params as Record<string, RustJson> };
}

/** Код `limit_exceeded` обязан нести направление `input` или `output` (ADR-0013 §3). */
function checkLimitDirection(code: string, params: Record<string, unknown>): void {
  if (code === "limit_exceeded" && params.direction !== "input" && params.direction !== "output") {
    throw invalidResponse("limit_exceeded без допустимого направления");
  }
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** `.sha256` в виде «hex» или «hex  имя» (как `sha256sum`). */
function parseSha256File(text: string): string | null {
  const first = text.trim().split(/\s+/)[0] ?? "";
  return /^[0-9a-f]{64}$/.test(first) ? first : null;
}

/**
 * Каталог `native/` артефакта от файла модуля: ровно один кандидат на режим, оба внутри корня плагина (S-02):
 * `../native/` от `dist/server.js` и `../../../native/` от `src/adapters/bb/rust-core.ts`. Выше корня не ищется.
 */
export function locateRustCoreArtifact(moduleUrl: string, exists: (path: string) => boolean = existsSync): string | null {
  const dir = dirname(fileURLToPath(moduleUrl));
  const root = rustCoreRootOf(dir);
  if (root === null) return null;
  const candidate = join(root, "native", RUST_CORE_ARTIFACT);
  return exists(candidate) ? candidate : null;
}

/** Корень плагина по каталогу модуля: `<корень>/dist` или `<корень>/src/adapters/bb`; иное расположение — `null` (M-11). */
function rustCoreRootOf(dir: string): string | null {
  if (basename(dir) === "dist") return dirname(dir);
  const tail = ["src", "adapters", "bb"];
  const parts = dir.split(sep);
  const ends = tail.every((name, i) => parts[parts.length - tail.length + i] === name);
  return ends ? dirname(dirname(dirname(dir))) : null;
}

/** Отказ по статусу `imperium_call`; `null` — ответ записан. */
function statusRefusal(status: number): RustCoreError | null {
  if (status === STATUS.ok) return null;
  if (status === STATUS.limit) return new RustCoreError("limit_exceeded", "вход выше лимита модуля", { direction: "input" });
  if (status === STATUS.failed) return new RustCoreError("core_unavailable", "модуль сообщил о сбое");
  if (status === STATUS.encodeFailed) return new RustCoreError("core_response_invalid", "модуль не смог закодировать ответ");
  return new RustCoreError("core_call_failed", `статус ${status}`, { status });
}

interface Reply {
  ptr: number;
  len: number;
}

function copyReply(e: RustCoreExports, reply: Reply, limit: number): Uint8Array {
  if (reply.len > limit) throw new RustCoreError("limit_exceeded", "выход выше лимита", { direction: "output" });
  if (reply.ptr === 0 || reply.ptr + reply.len > e.memory.buffer.byteLength) throw new RustCoreError("core_response_invalid", "адрес ответа вне памяти");
  return new Uint8Array(e.memory.buffer, reply.ptr, reply.len).slice();
}

function exchange(e: RustCoreExports, request: Uint8Array, slots: number, inPtr: number, limit: number, reply: Reply): Uint8Array {
  if (request.length > 0) {
    if (inPtr === 0) throw new RustCoreError("core_call_failed", "нет памяти под вход");
    new Uint8Array(e.memory.buffer, inPtr, request.length).set(request);
  }
  const status = e.imperium_call(inPtr, request.length, slots, slots + 8);
  const view = new DataView(e.memory.buffer);
  reply.ptr = view.getUint32(slots, true);
  reply.len = view.getUint32(slots + 8, true);
  const refusal = statusRefusal(status);
  if (refusal !== null) throw refusal;
  return copyReply(e, reply, limit);
}

/**
 * Один вызов по протоколу владения: хост копирует ответ и освобождает каждый блок ровно один раз.
 * Трап модуля на операции разбора (`source`) оставляет прежний экземпляр нетронутым: его блоки не освобождаются,
 * он отбрасывается целиком (ADR-0013 §5, D314).
 */
function rawCall(e: RustCoreExports, request: Uint8Array, limit: number, source: boolean): Uint8Array {
  if (request.length > limit) throw new RustCoreError("limit_exceeded", "вход выше лимита", { direction: "input" });
  const slots = e.imperium_alloc(16);
  if (slots === 0) throw new RustCoreError("core_call_failed", "нет памяти под слоты");
  const inPtr = request.length === 0 ? 0 : e.imperium_alloc(request.length);
  const reply: Reply = { ptr: 0, len: 0 };
  let trapped = false;
  try {
    return exchange(e, request, slots, inPtr, limit, reply);
  } catch (error) {
    trapped = source && !(error instanceof RustCoreError);
    throw error;
  } finally {
    if (!trapped) {
      if (reply.ptr !== 0) e.imperium_free(reply.ptr, reply.len);
      if (inPtr !== 0) e.imperium_free(inPtr, request.length);
      e.imperium_free(slots, 16);
    }
  }
}

type Version = { readonly abi: number; readonly schema: number };

function buildRequest(op: string, payload: RustJson, version: Version): Uint8Array {
  if (typeof op !== "string" || !/^[a-z][a-z0-9_]*$/.test(op)) throw new RustCoreError("invalid_request", "имя операции");
  const request = encodeRequest({ abi: version.abi, schema: version.schema, op, payload });
  if (op === "quality_measure_file" && request.length > 4 * 1024 * 1024) {
    throw new RustCoreError("limit_exceeded", undefined, { direction: "input" });
  }
  return request;
}

const nameOf = (error: unknown): string => (error instanceof Error ? error.name : "ошибка");

interface ArtifactFiles {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly coreVersion: string;
}

interface RawArtifact {
  readonly bytes: Uint8Array;
  readonly expectedSha: string | null;
  readonly info: unknown;
}

/** Читает артефакт, `.sha256` и `BUILD-INFO.json` рядом с ним (отсутствующий файл — `null`). */
function readArtifactFiles(path: string, readFile: (p: string) => Uint8Array, exists: (p: string) => boolean): RawArtifact {
  try {
    const bytes = readFile(path);
    const expectedSha = exists(`${path}.sha256`) ? parseSha256File(decoder.decode(readFile(`${path}.sha256`))) : null;
    const infoPath = join(dirname(path), "BUILD-INFO.json");
    const info: unknown = exists(infoPath) ? strictParse(readFile(infoPath)) : null;
    return { bytes, expectedSha, info };
  } catch (error) {
    throw new RustCoreError("core_load_failed", `чтение артефакта: ${error instanceof Error ? error.message : "ошибка"}`);
  }
}

const mismatch = (message: string, reason: string): RustCoreError => new RustCoreError("core_artifact_mismatch", message, { reason });

/** Сверка размера, sha256 и BUILD-INFO.json. Бросает `RustCoreError`. */
function verifyArtifact(raw: RawArtifact, sha256: string): ArtifactFiles {
  const { bytes, expectedSha, info } = raw;
  if (bytes.length === 0 || bytes.length > MAX_ARTIFACT_BYTES) throw new RustCoreError("core_load_failed", "размер артефакта вне допустимого");
  if (expectedSha === null) throw mismatch("нет .sha256 рядом с артефактом", "missing_sha256");
  if (sha256 !== expectedSha) throw mismatch("sha256 артефакта не совпадает с .sha256", "sha256");
  if (!isPlain(info) || typeof info.core_version !== "string") throw mismatch("нет core_version в BUILD-INFO.json", "missing_build_info");
  if (info.abi !== RUST_CORE_ABI || info.schema !== RUST_CORE_SCHEMA) throw mismatch("abi/schema в BUILD-INFO.json не поддерживаются", "build_info_versions");
  return { bytes, sha256, coreVersion: info.core_version };
}

/** Компиляция с проверкой формы: без импортов из окружения, ровно экспорты ABI v1. */
async function compileChecked(bytes: Uint8Array): Promise<WebAssembly.Module> {
  let module: WebAssembly.Module;
  try {
    module = await WebAssembly.compile(bytes as Uint8Array<ArrayBuffer>);
  } catch (error) {
    throw new RustCoreError("core_load_failed", `модуль не компилируется: ${nameOf(error)}`);
  }
  const imports = WebAssembly.Module.imports(module);
  if (imports.length > 0) throw new RustCoreError("core_load_failed", `импорты из окружения запрещены (${imports.length})`, { reason: "imports_not_allowed" });
  const exported = WebAssembly.Module.exports(module).map((entry) => entry.name).sort();
  if (exported.join(",") !== [...REQUIRED_EXPORTS].sort().join(",")) throw new RustCoreError("core_load_failed", "набор экспортов не соответствует ABI v1", { reason: "exports" });
  return module;
}

/** Новый экземпляр из проверенного модуля (синхронно: так же работает пересоздание между вызовами). */
function instantiateChecked(module: WebAssembly.Module, wrap: RustCoreOptions["wrapExports"]): RustCoreExports {
  let instance: WebAssembly.Instance;
  try {
    instance = new WebAssembly.Instance(module, {});
  } catch (error) {
    throw new RustCoreError("core_load_failed", `модуль не создаётся: ${nameOf(error)}`);
  }
  const raw = instance.exports as unknown as RustCoreExports;
  const e = wrap === undefined ? raw : wrap(raw);
  let abi: number;
  try {
    abi = e.imperium_abi_version();
  } catch {
    throw new RustCoreError("core_load_failed", "imperium_abi_version завершился сбоем");
  }
  if (abi !== RUST_CORE_ABI) throw new RustCoreError("unsupported_abi", `модуль поддерживает abi ${abi}`, { module: abi });
  return e;
}

export function createRustCore(options: RustCoreOptions = {}): RustCore {
  const limit = options.limit ?? RUST_CORE_LIMIT;
  const readFile = options.readFile ?? ((path: string): Uint8Array => readFileSync(path));
  const exists = options.exists ?? existsSync;
  let state: RustCoreState = "not_started";
  let failure: string | null = null;
  let exportsOf: RustCoreExports | null = null;
  let artifactPath: string | null = null;
  let sha256: string | null = null;
  let coreVersion: string | null = null;
  let calls = 0;
  let compiled: WebAssembly.Module | null = null;
  let instances = 0;
  let recycles = 0;
  let sourceTraps = 0;
  let disposed = false;

  // Состояние меняют вложенные функции: чтение через функцию не даёт TypeScript сузить тип по присваиванию.
  const currentState = (): RustCoreState => state;
  const disposedError = (): RustCoreError => new RustCoreError("core_unavailable", "ядро освобождено", { state: "not_started" });
  /** Бросает после `dispose`: проверяется перед всем, что могло бы оживить освобождённую обёртку. */
  const refuseDisposed = (): void => {
    if (disposed) throw disposedError();
  };
  const fail = (error: RustCoreError): never => {
    state = "failed";
    failure = error.message;
    exportsOf = null;
    throw error;
  };

  function requireReady(): RustCoreExports {
    const e = exportsOf;
    if (state === "ready" && e !== null) return e;
    throw new RustCoreError("core_unavailable", state === "failed" ? (failure ?? "ядро в состоянии failed") : "ядро не запущено", { state });
  }

  /** Новый экземпляр из проверенного модуля; сбой создания переводит ядро в `failed`. */
  function renewInstance(module: WebAssembly.Module): void {
    try {
      exportsOf = instantiateChecked(module, options.wrapExports);
    } catch (error) {
      fail(error instanceof RustCoreError ? error : new RustCoreError("core_unavailable", `пересоздание экземпляра: ${nameOf(error)}`));
    }
    instances += 1;
  }

  /**
   * Трап на операции разбора исходников (ADR-0013 §5, D314): прежний экземпляр отбрасывается, новый создаётся из того же
   * проверенного модуля, ядро остаётся `ready`, вызывающий получает `core_source_trap`. Данные запроса в ошибку не попадают.
   */
  function isolateSourceTrap(error: unknown): never {
    const module = compiled;
    if (module === null) return fail(new RustCoreError("core_unavailable", "нет проверенного модуля"));
    renewInstance(module);
    sourceTraps += 1;
    throw new RustCoreError("core_source_trap", `сбой разбора в модуле: ${nameOf(error)}`);
  }

  /** Обмен с модулем. Трап на операции разбора — изоляция (`core_source_trap`); иной трап или исключение — `failed`. */
  function transport(e: RustCoreExports, request: Uint8Array, source: boolean): Uint8Array {
    try {
      return rawCall(e, request, limit, source);
    } catch (error) {
      if (!(error instanceof RustCoreError)) {
        if (source) return isolateSourceTrap(error);
        return fail(new RustCoreError("core_unavailable", `сбой модуля: ${nameOf(error)}`, { trap: true }));
      }
      if (breaksCore(error)) fail(error);
      throw error;
    }
  }

  /** Заменяет раздутый экземпляр новым из того же проверенного модуля (между вызовами, состояние остаётся ready). */
  function recycleIfBloated(e: RustCoreExports): void {
    if (compiled === null || e.memory.buffer.byteLength <= RUST_CORE_RECYCLE_BYTES) return;
    renewInstance(compiled);
    recycles += 1;
  }

  /** Ответ разбирается строго; любой дефект — ядро failed (ADR-0013 §5: прежний экземпляр больше не используется). */
  function parseOrFail(response: Uint8Array): ReturnType<typeof parseResponse> {
    try {
      return parseResponse(response);
    } catch (error) {
      return fail(error instanceof RustCoreError ? error : invalidResponse(`разбор ответа не удался: ${nameOf(error)}`));
    }
  }

  function invoke(op: string, payload: RustJson, version: Version = { abi: RUST_CORE_ABI, schema: RUST_CORE_SCHEMA }): RustJson {
    const e = requireReady();
    calls += 1;
    const parsed = parseOrFail(transport(e, buildRequest(op, payload, version), RUST_CORE_SOURCE_OPS.includes(op)));
    // D114: корректный отказ при статусе 0 выдаём вызывающему только после проверки памяти.
    recycleIfBloated(e);
    if (!parsed.ok) throw new RustCoreError(parsed.code, undefined, parsed.params);
    if ((op === "sha256" || op === "quality_decision_id") && !digest.safeParse(parsed.result).success) {
      return fail(invalidResponse(`${op}: неверная форма хэша`));
    }
    if (op === "quality_decide" && !gateVerdictSchema.safeParse(parsed.result).success) {
      return fail(invalidResponse("quality_decide: неверная форма вердикта"));
    }
    return parsed.result;
  }

  /** Самотест `core_info` против BUILD-INFO.json (ADR-0013 §4). */
  function selfTest(expectedVersion: string): void {
    let probe: RustJson;
    try {
      probe = invoke("core_info", {});
    } catch (error) {
      if (currentState() === "failed") throw error; // invoke уже перевёл ядро в failed (trap)
      throw new RustCoreError("core_load_failed", error instanceof RustCoreError ? `самотест core_info: ${error.code}` : "самотест core_info");
    }
    if (!isPlain(probe) || probe.core_version !== expectedVersion || probe.schema_version !== RUST_CORE_SCHEMA) {
      throw new RustCoreError("core_artifact_mismatch", "core_info не совпадает с BUILD-INFO.json", { reason: "core_version" });
    }
  }

  async function load(): Promise<void> {
    const path = options.artifactPath ?? locateRustCoreArtifact(options.moduleUrl ?? import.meta.url, exists);
    if (path === null || !exists(path)) throw new RustCoreError("core_artifact_missing", `native/${RUST_CORE_ARTIFACT} не найден`);
    artifactPath = path;
    const raw = readArtifactFiles(path, readFile, exists);
    sha256 = sha256Hex(raw.bytes); // фактический хэш доступен диагностике и при расхождении
    const files = verifyArtifact(raw, sha256);
    const module = await compileChecked(files.bytes);
    refuseDisposed(); // поздняя загрузка не присваивает модуль, не публикует экспорты и не меняет состояние
    compiled = module;
    exportsOf = instantiateChecked(compiled, options.wrapExports);
    instances += 1;
    state = "ready";
    coreVersion = files.coreVersion;
    selfTest(files.coreVersion);
    calls = 0;
  }

  /** Всё, что относится к одной загрузке; накопленные счётчики не трогаются. */
  function unload(): void {
    state = "not_started";
    failure = null;
    exportsOf = null;
    compiled = null;
    artifactPath = null;
    sha256 = null;
    coreVersion = null;
  }

  async function start(): Promise<void> {
    refuseDisposed();
    unload();
    try {
      await load();
    } catch (error) {
      refuseDisposed(); // сбой загрузки после освобождения не переводит обёртку в failed
      if (currentState() === "failed") throw error;
      fail(error instanceof RustCoreError ? error : new RustCoreError("core_load_failed", `непредвиденный сбой загрузки: ${nameOf(error)}`));
    }
  }

  function dispose(): void {
    disposed = true;
    unload();
  }

  return {
    start,
    dispose,
    call: (op, payload = {}, version) => invoke(op, payload, version),
    state: () => state,
    diagnostics: () => ({ state, failure, artifactPath, sha256, coreVersion, calls, instances, instanceRecycles: recycles, sourceTraps, memoryBytes: exportsOf?.memory.buffer.byteLength ?? 0 }),
  };
}

// ADR-0014 §3.1. Обязательность задаёт только контроллер.
const gateReasons = [
  "gate_passed",
  "gate_passed_observe",
  "policy_missing_default_observe",
  "violation_required",
  "regression_new_symbol",
  "regression_known_symbol",
  "debt_carried",
  "budget_exceeded",
  "scope_forbidden",
  "scope_read_only",
  "scope_register_limit",
  "protected_symbol_hit",
  "behavior_test_removed",
  "behavior_assertion_weakened",
  "behavior_test_disabled",
  "behavior_baseline_changed",
  "behavior_lint_disabled",
  "policy_changed_in_candidate",
  "profile_insufficient",
  "profile_tool_error",
  "stale_snapshot",
  "stale_policy",
  "stale_base",
  "i18n_missing_key",
  "i18n_fallback_used",
  "i18n_syntax",
  "i18n_placeholder_name",
  "i18n_placeholder_type",
  "i18n_plural_category",
  "i18n_extra_key",
  "i18n_catalog_format",
  "check_failed",
  "perf_p95_exceeded",
  "perf_regression",
  "perf_error_rate",
  "perf_insufficient_samples",
  "perf_noisy",
  "perf_incomparable",
  "perf_invalid_sample",
  "perf_baseline_zero",
  "policy_conflict",
  "policy_unknown_field",
  "policy_unsupported_schema",
  "architecture_forbidden_edge",
  "budget_inconsistent",
  "not_measured",
  "profile_not_applicable",
  "i18n_source_locale_mismatch",
  "policy_changed_in_candidate_control",
] as const;
export type GateReasonCode = typeof gateReasons[number];
type GateKey = { profile: "architecture" | "static" | "i18n"; id: null }
  | { profile: "project-checks"; id: string } | { profile: "performance"; id: string | null };
type GateFinding = {
  id: string; rule: string; kind: "violation" | "debt" | "info"; in_base: boolean;
  path?: string; symbol?: string; line?: number; observed?: number; threshold?: number;
};
type GateObservation = GateKey & { findings: GateFinding[] } & (
  | { state: "ran"; cause: null }
  | { state: "not_applicable"; cause: null }
  | { state: "not_run"; cause: "no_capacity_before_claim" | "permission_before_claim" | "permission_after_claim" | "missing_data" }
  | { state: "error"; cause: "lost_after_claim" | "probe_error" | "process_error" }
);
export type GateFacts = {
  snapshot: { base_commit: string; candidate_commit: string; snapshot_sha256: string; changed_paths: string[] };
  policy: {
    revision: string; sha256: string; mode: "observe" | "strict" | "no-regression";
    profiles: (GateKey & { required: boolean })[]; exclusions: RustJson[]; exceptions_now: string;
  };
  expected: { base_commit: string; policy_sha256: string; snapshot_sha256: string };
  env_fingerprint: string; budget_sha256: string; core_version: string; rules_version: string;
  base_measure: null | {
    base_commit: string; rules_version: string; profile: "static";
    symbols: { path: string; symbol: string; rule: string; value: number }[];
  };
  profiles: GateObservation[];
};
const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const gateVerdictSchema = z.strictObject({
  status: z.enum(["passed", "red", "insufficient", "stale", "tool_error"]),
  blocking: z.boolean(),
  deferred: z.boolean(),
  charge: z.literal([0, 1]),
  gaps: z.array(z.string()),
  reasons: z.array(z.enum(gateReasons)).min(1),
  finding_ids: z.array(z.string().regex(/^[0-9a-f]{32}$/)),
  observed_violations: z.int().nonnegative(),
  error_fingerprint: digest.nullable(),
  decision_id: digest,
});
export type GateVerdict = z.infer<typeof gateVerdictSchema>;
