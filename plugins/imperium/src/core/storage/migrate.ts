// Определения миграций как данные и раннер (ADR-0002 §3, C-STO-1). Миграции только вперёд:
// индекс оператора на хосте = позиция в плоском массиве, порядок выпущенных операторов замораживает migrations.lock.
import { evaluateSchemaState, type SafeModeReason } from "./safe-mode.ts";
import { storageFail, storageOk, type SqlPort, type SqlReader, type StorageResult } from "./sql-port.ts";

export type MigrationGroup = "additive" | "breaking";

export interface MigrationDef {
  /** Логический номер из диапазона владельца (plans/README §2.4): четыре цифры. */
  readonly logical: string;
  /** Версия схемы после применения (meta.schema_version). */
  readonly version: number;
  readonly group: MigrationGroup;
  /** По одному SQL-оператору на элемент; выпущенный оператор не правится. */
  readonly statements: readonly string[];
}

/** Порт `bb.storage.migrate(db, statements)`: применяет неприменённые операторы одной транзакцией. */
export interface MigrationHost {
  apply(statements: readonly string[]): void;
  /** Сколько операторов хост уже применил (строки `_bb_migrations`); 0 на пустой базе. */
  appliedCount(): number;
}

/**
 * Последний оператор каждой миграции: версия схемы пишется в той же транзакции хоста, что и операторы
 * (ADR-0002 §3). Время берётся из SQLite, поэтому текст оператора не зависит от вызывающего.
 */
export const schemaVersionStatement = (version: number): string => {
  const insert =
    "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES " +
    `('schema_version', '${version}', CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000, 'system') `;
  // Версия 1 — текст выпущенной миграции 0001: его отпечаток в migrations.lock не меняется (P3A-04e).
  if (version === 1) return insert + "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at";
  // Версии выше 1 значение не понижают: оператор позднее применённой миграции не откатывает schema_version назад.
  return (
    insert +
    "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at " +
    "WHERE CAST(meta.value AS INTEGER) < CAST(excluded.value AS INTEGER)"
  );
};

/** Хост отверг изменённый/переиспользованный оператор (`modified`) либо оператор упал (`failed`). */
export class MigrationHostRejected extends Error {
  override readonly name = "MigrationHostRejected";
  constructor(readonly kind: "modified" | "failed", message: string) {
    super(message);
  }
}

const knownVersion = (defs: readonly MigrationDef[]): number => defs.reduce((max, d) => Math.max(max, d.version), 0);
const findMultiStatement = (defs: readonly MigrationDef[]): MigrationDef | undefined =>
  defs.find((d) => d.statements.some((st) => !isSingleStatement(st)));

export const flattenMigrations = (defs: readonly MigrationDef[]): string[] => defs.flatMap((d) => d.statements);

// ── Замок migrations.lock ────────────────────────────────────────────────────────────────────────

export interface LockEntry {
  readonly logical: string;
  /** Порядковый номер выпуска: 1, 2, 3… строго +1 к предыдущей записи (ADR-0002 §3); назначает интегратор. */
  readonly version: number;
  readonly statements: number;
  /** FNV-1a 64 по операторам: обнаруживает правку выпущенного текста (не криптографический). */
  readonly fingerprint: string;
}

/** FNV-1a 64 бита по кодовым единицам UTF-16; операторы разделены символом NUL. */
export function fingerprintStatements(statements: readonly string[]): string {
  const mask = (1n << 64n) - 1n;
  let h = 0xcbf29ce484222325n;
  const text = statements.join("\u0000");
  for (let i = 0; i < text.length; i += 1) {
    h = ((h ^ BigInt(text.charCodeAt(i))) * 0x100000001b3n) & mask;
  }
  return h.toString(16).padStart(16, "0");
}

export function buildMigrationLock(defs: readonly MigrationDef[]): string {
  const head = "# migrations.lock — выпущенные миграции в порядке выпуска. Только дописывать в конец; правка записи = правка выпущенного оператора.\n";
  return head + defs.map((d) => `${d.logical} version=${d.version} statements=${d.statements.length} fingerprint=${fingerprintStatements(d.statements)}`).join("\n") + "\n";
}

const LOCK_LINE = /^(\d{4}) version=(\d+) statements=(\d+) fingerprint=([0-9a-f]+)$/;

export function parseMigrationLock(text: string): LockEntry[] {
  const out: LockEntry[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const m = LOCK_LINE.exec(line);
    if (!m) throw new Error(`migrations.lock: не разобрана строка «${line}»`);
    out.push({ logical: m[1] as string, version: Number(m[2]), statements: Number(m[3]), fingerprint: m[4] as string });
  }
  return out;
}

const multiStatementViolation = (logical: string) =>
  lockViolation("multi_statement", `Оператор миграции ${logical} содержит несколько SQL-инструкций: один элемент — одна инструкция.`);
const lockViolation = (reason: string, message: string) => storageFail("migration_lock_violation", message, reason);

/**
 * Состав `defs` = замок + новые: замороженный префикс совпадает по номеру, числу операторов и тексту;
 * новые добавлены в конец, номера уникальны и идут по возрастанию. Возвращает число замороженных записей.
 */
export function verifyMigrationLock(defs: readonly MigrationDef[], lock: readonly LockEntry[]): StorageResult<number> {
  for (const d of defs) {
    if (!/^\d{4}$/.test(d.logical)) {
      return lockViolation("bad_number", `Номер миграции «${d.logical}» должен состоять из четырёх цифр.`);
    }
  }
  for (const d of defs) {
    if (!inOwnerRange(d.logical)) {
      return lockViolation("out_of_range", `Номер миграции ${d.logical} вне диапазонов владельцев (plans/README §2.4).`);
    }
  }
  for (const d of defs) {
    const multi = d.statements.find((st) => !isSingleStatement(st));
    if (multi !== undefined) {
      return multiStatementViolation(d.logical);
    }
  }
  for (const d of defs) {
    if (d.statements.at(-1) !== schemaVersionStatement(d.version)) {
      return lockViolation("version_statement_missing", `Последний оператор миграции ${d.logical} должен записывать версию схемы ${d.version} (ADR-0002 §3).`);
    }
  }
  if (defs.length < lock.length) {
    return lockViolation("removed", "Выпущенная миграция удалена из состава: список операторов хоста может только расти.");
  }
  for (let i = 0; i < lock.length; i += 1) {
    const entry = lock[i] as LockEntry;
    const def = defs[i] as MigrationDef;
    if (def.logical !== entry.logical) {
      return lockViolation("reordered", `На позиции ${i} ожидалась миграция ${entry.logical}, найдена ${def.logical}: вставка в середину и переупорядочение запрещены.`);
    }
    if (def.version !== entry.version || def.statements.length !== entry.statements || fingerprintStatements(def.statements) !== entry.fingerprint) {
      return lockViolation("modified", `Выпущенная миграция ${entry.logical} изменена: хост отвергнет такой оператор.`);
    }
  }
  const seen = new Set(lock.map((e) => e.logical));
  let previous: string | null = null;
  for (const def of defs.slice(lock.length)) {
    if (seen.has(def.logical)) {
      return lockViolation("number_reused", `Номер миграции ${def.logical} уже использован.`);
    }
    if (previous !== null && def.logical < previous) {
      return lockViolation("new_not_ascending", `Новые миграции должны идти по возрастанию номера: ${def.logical} после ${previous}.`);
    }
    seen.add(def.logical);
    previous = def.logical;
  }
  // Версия — порядковый номер выпуска: первая 1, каждая следующая строго +1 (ADR-0002 §3, T257 F-4).
  for (let i = 0; i < defs.length; i += 1) {
    const def = defs[i] as MigrationDef;
    const previousVersion = i === 0 ? 0 : (defs[i - 1] as MigrationDef).version;
    if (def.version < previousVersion) {
      return lockViolation("version_decreasing", `Версия схемы миграции ${def.logical} меньше предыдущей: версия не убывает.`);
    }
    if (def.version !== previousVersion + 1) {
      return lockViolation("version_not_sequential", `Версия миграции ${def.logical} равна ${def.version}, ожидалась ${previousVersion + 1}: версии идут подряд, строго +1.`);
    }
  }
  return storageOk(lock.length);
}

/**
 * Один оператор — одна SQL-инструкция: точка с запятой допустима только в конце, внутри строк, кавычек, комментариев
 * и в теле триггера (между BEGIN и END). Лёгкий разбор, не полный парсер SQL.
 */
export function isSingleStatement(sql: string): boolean {
  const isTrigger = /^\s*create\s+(?:temp(?:orary)?\s+)?trigger\b/i.test(sql);
  let inBody = false;
  let caseDepth = 0;
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql.charAt(i);
    const two = sql.slice(i, i + 2);
    if (c === "'" || c === '"' || c === "`") {
      const close = sql.indexOf(c, i + 1);
      i = close === -1 ? n : close + 1;
      continue;
    }
    if (two === "--") {
      const nl = sql.indexOf("\n", i);
      i = nl === -1 ? n : nl + 1;
      continue;
    }
    if (two === "/*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    if (isTrigger && !inBody && /^begin\b/i.test(sql.slice(i, i + 6)) && /\W/.test(sql.charAt(i - 1) || " ")) inBody = true;
    if (c === ";") {
      if (inBody) {
        i += 1;
        continue;
      }
      return sql.slice(i + 1).replace(/(?:\s+|--[^\n]*\n?|\/\*[\s\S]*?\*\/)+/g, "") === "";
    }
    // `new.end`/`old.end` — имя поля, а не закрывающий END: перед ключевым словом не должно быть ни буквы, ни точки.
    if (inBody && /[^\w.]/.test(sql.charAt(i - 1) || " ")) {
      if (/^case\b/i.test(sql.slice(i, i + 5))) caseDepth += 1;
      else if (/^end\b/i.test(sql.slice(i, i + 4))) {
        if (caseDepth > 0) caseDepth -= 1;
        else inBody = false;
      }
    }
    i += 1;
  }
  return !inBody;
}

/** Диапазоны логических номеров (plans/README §2.4, закрытый список). */
const OWNER_RANGES: readonly (readonly [string, string])[] = [
  ["0001", "0001"], ["0010", "0099"], ["0100", "0199"], ["0200", "0259"], ["0300", "0379"], ["0400", "0449"], ["0500", "0549"],
];
const inOwnerRange = (logical: string): boolean => OWNER_RANGES.some(([lo, hi]) => logical >= lo && logical <= hi);

// ── Раннер ───────────────────────────────────────────────────────────────────────────────────────

export interface MigrationDeps {
  readonly port: SqlPort;
  readonly host: MigrationHost;
  readonly defs: readonly MigrationDef[];
  /**
   * Источник времени (мс эпохи) для срока разрешения `breaking` по копии (ADR-0002 §3): обязателен, системные часы ядро не читает.
   * Если во время выполнения он не функция или вернул не число, срок проверить нельзя — `breaking` не применяется (`backup_required`).
   */
  readonly now: () => number;
}

export interface MigrationOutcome {
  readonly status: "ready" | "safe_mode";
  readonly schemaVersion: number;
  readonly reason?: SafeModeReason;
}

/**
 * Применяет миграции одним вызовом хоста: хост пропускает применённое (и отвергает изменённый текст), остальное идёт
 * одной транзакцией; версию схемы пишет последний оператор миграции, раннер её не пишет (ADR-0002 §3).
 * Если впереди `breaking`-миграция без действующего разрешения по копии (`meta.backup_*`, срок 24 ч), хосту отдаётся
 * только префикс до неё, и раннер сообщает безопасный режим `backup_required`.
 * Незавершённая миграция узнаётся по числу применённых операторов: больше, чем ожидается для `meta.schema_version`,
 * и все лишние операторы известны — достраиваем (применение идемпотентно); лишних, неизвестных этой программе,
 * больше, чем в её списке, — безопасный режим `schema_too_new` (запускается прежняя версия программы).
 * База новее кода — безопасный режим без записи. Повтор безопасен.
 */
export function runMigrations(deps: MigrationDeps): StorageResult<MigrationOutcome> {
  const { port, host, defs } = deps;
  // Правило ядра «один оператор — одна инструкция» действует до любого вызова хоста: хост принимает несколько
  // инструкций (`database.exec`), и барьера дальше нет (ревью T138/QA T137, D-1).
  const multi = findMultiStatement(defs);
  if (multi) return multiStatementViolation(multi.logical);
  const known = knownVersion(defs);
  // Решение «безопасный режим / какая группа заблокирована» — один помощник, на нём же `blockedBreakingGroup` (T346 R-02, T380 R-01).
  const gate = breakingGate(defs, host, { reader: port, now: deps.now });
  if (gate.kind === "safe_mode") return storageOk({ status: "safe_mode", schemaVersion: gate.schemaVersion, reason: gate.reason });
  const blocked = gate.kind === "blocked" ? gate.index : -1;
  const included = blocked === -1 ? defs : defs.slice(0, blocked);
  if (included.length > 0) {
    try {
      host.apply(flattenMigrations(included));
    } catch (error) {
      if (error instanceof MigrationHostRejected) {
        return error.kind === "modified"
          ? storageFail("migration_modified", `Применённая миграция изменена: ${error.message}. Выпущенные операторы править нельзя.`)
          : storageFail("migration_failed", `Миграция не применена: ${error.message}.`);
      }
      throw error;
    }
  }
  const version = evaluateSchemaState(port, known).version;
  // Разрешение одноразовое (ADR-0002 §3): после применения группы его версия не выше схемы — ключ снимается.
  if (included.length > 0) consumePermit(port, version);
  if (blocked !== -1) return storageOk({ status: "safe_mode", schemaVersion: version, reason: "backup_required" });
  return storageOk({ status: "ready", schemaVersion: version });
}

/** Что нужно знать о `meta` и времени, чтобы решить судьбу `breaking`-группы: только чтение. */
export interface BreakingGateMeta {
  readonly reader: SqlReader;
  /** Источник времени (мс эпохи) для срока разрешения; ядро системные часы не читает. */
  readonly now: () => number;
}

type BreakingGate =
  | { readonly kind: "safe_mode"; readonly reason: SafeModeReason; readonly schemaVersion: number }
  | { readonly kind: "empty" }
  | { readonly kind: "clear" }
  | { readonly kind: "blocked"; readonly index: number; readonly version: number };

/**
 * Единственное место, где решается, нужна ли копия (ADR-0002 §3, T346 R-02): безопасный режим по состоянию схемы,
 * по счётчику операторов хоста (база новее кода), по пустой `meta` при применённых операторах или пользовательских
 * таблицах; иначе — первая `breaking`-группа выше схемы без полного действующего разрешения. Ничего не пишет.
 */
function breakingGate(defs: readonly MigrationDef[], host: MigrationHost, meta: BreakingGateMeta): BreakingGate {
  const state = evaluateSchemaState(meta.reader, knownVersion(defs));
  if (state.safeMode && state.reason) return { kind: "safe_mode", reason: state.reason, schemaVersion: state.version };
  const reader = meta.reader;
  const applied = host.appliedCount();
  // ADR-0002 §3 (б)/(в): применённых операторов больше, чем знает эта программа (она старше базы) — безопасный режим.
  // Применённых больше ожидаемого для `meta.schema_version`, но не больше известного списка — миграция оборвана
  // до записи версии: ветка (б), применение идемпотентно достроит остаток и версию.
  if (applied > flattenMigrations(defs).length) return { kind: "safe_mode", reason: "schema_too_new", schemaVersion: state.version };
  // Пустая база: `meta` нет И хост ничего не применял — терять нечего, копия не требуется, читать `meta` нельзя.
  // `meta` нет, но операторы применены — схема повреждена: безопасный режим, хосту `breaking` не отдаётся.
  const noMeta = !reader.get("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='meta'");
  // Полный сброс (T196, M-04): нет и `meta`, и `_bb_migrations`, но пользовательские таблицы есть — это не пустая база.
  if (noMeta && (applied > 0 || hasUserTables(reader))) return { kind: "safe_mode", reason: "schema_unreadable", schemaVersion: 0 };
  if (noMeta) return { kind: "empty" };
  const index = defs.findIndex((d) => d.group === "breaking" && d.version > state.version && !backupPermits(reader, d.version, meta.now));
  const group = defs[index];
  return group === undefined ? { kind: "clear" } : { kind: "blocked", index, version: group.version };
}

/**
 * Версия `breaking`-группы, которой не хватает действующего разрешения по копии, либо `null`: копия не нужна (нет такой
 * группы, база пуста, либо база в безопасном режиме — `schema_too_new`/`schema_unreadable`, копия бессмысленна).
 * Чистая: читает `meta` и счётчик хоста, ничего не пишет. Раннер и адаптер вызывают её одну (ADR-0002 §3).
 */
export function blockedBreakingGroup(
  defs: readonly MigrationDef[],
  host: MigrationHost,
  meta: BreakingGateMeta,
): { readonly version: number } | null {
  // Список, который раннер отвергнет до хоста (оператор из нескольких инструкций), копии не требует: отказ с кодом выдаёт раннер (T380 R-03).
  if (findMultiStatement(defs) !== undefined) return null;
  const gate = breakingGate(defs, host, meta);
  return gate.kind === "blocked" ? { version: gate.version } : null;
}

/** Срок разрешения по копии: 24 ч (ПТУ-9, ADR-0002 §3); ровно 24 ч допустимо, 24 ч + 1 мс — нет. */
const PERMIT_MAX_AGE_MS = 86_400_000;

/**
 * Разрешение `breaking`-группы версии `version` (ADR-0002 §3): все четыре ключа `meta.backup_*` на месте, версия совпадает,
 * sha256 и файл непусты, отметка проверки — целое неотрицательное число не позже `now` и не старше 24 ч.
 */
function backupPermits(port: SqlReader, version: number, now: () => number): boolean {
  const rows = port.all<{ key: string; value: string }>(
    "SELECT key, value FROM meta WHERE key IN ('backup_verified_for_version','backup_last_sha256','backup_last_file','backup_last_verified_at')",
  );
  const get = (key: string): string => rows.find((r) => r.key === key)?.value ?? "";
  if (get("backup_verified_for_version") !== String(version)) return false;
  if (get("backup_last_sha256").trim() === "" || get("backup_last_file").trim() === "") return false;
  if (typeof now !== "function") return false;
  const stamp = get("backup_last_verified_at");
  if (!/^\d+$/.test(stamp)) return false;
  const current = now();
  if (!Number.isFinite(current)) return false;
  const age = current - Number(stamp);
  return age >= 0 && age <= PERMIT_MAX_AGE_MS;
}

/**
 * Снимает разрешение, когда применена группа его версии (схема достигла версии из ключа). Снятие не в транзакции хоста: список
 * операторов заморожен замком, свой оператор в неё не добавить. Обрыв между применением и снятием безвреден (T298 R-02): версии идут
 * подряд, а группа открывается только при `version > schema_version`, поэтому остаток ключа `V` при схеме `V` ничего не открывает
 * и снимается следующим запуском; сбой посреди группы откатывает хост, и разрешение остаётся в силе на срок копии.
 */
function consumePermit(port: SqlPort, schemaVersion: number): void {
  const row = port.get<{ value: string }>("SELECT value FROM meta WHERE key='backup_verified_for_version'");
  if (row !== undefined && /^\d+$/.test(row.value) && Number(row.value) <= schemaVersion) {
    port.run("DELETE FROM meta WHERE key='backup_verified_for_version'");
  }
}

/** Служебная таблица хоста `bb.storage.migrate`; не считается данными. */
const HOST_TABLE = "_bb_migrations";

/** Есть ли таблицы, кроме `sqlite_%` и служебной таблицы хоста: такая база не пуста, даже без `meta`. */
function hasUserTables(port: SqlReader): boolean {
  return port.get(
    "SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name <> ?",
    [HOST_TABLE],
  ) !== undefined;
}
