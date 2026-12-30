// Проверка копии (P8-02, ADR-0002 §4, S-04): копия подключается к ЖИВОМУ handle (тот же хостовый драйвер и процесс, второго
// открытия базы нет). Подключение, отключение и чтение копии идут только через узкий порт `BackupSqlPort` (P8-02d): здесь
// нет ни одного оператора копии. Затем проверка целостности, сверка `schema_version`, `instance_uuid` и числа строк с
// источником на момент снимка, отключение, SHA-256 файла.
// Всё синхронно: между снимком и проверкой никакая запись плагина не вклинивается. Содержимое строк в сообщения не попадает.
import { verifyJournal } from "../journal.ts";
import { isSecretMetaKey } from "../sensitive-names.ts";
import type { SqlParams, SqlReader } from "../sql-port.ts";
import { checkOutsidePlugin } from "./paths.ts";
import {
  BACKUP_ALIAS, backupFail, backupOk, type BackupDeps, type BackupResult, type BackupSqlPort, type FileInfo, type SnapshotFacts,
} from "./types.ts";

/** Читатель строк одной схемы: рабочая база (`SqlReader`) или подключённая копия (порт копии). */
type RowReader = <T>(sql: string, params?: SqlParams) => T[];

const mainRows = (reader: SqlReader): RowReader => (sql, params) => reader.all(sql, params);

/** Строки копии через порт; отказ порта (оператор не из перечня) — исключение: вызывающий превращает его в `unreadable`. */
const copyRows = (backup: BackupSqlPort): RowReader => (sql, params) => {
  const result = backup.readBackup(sql, params);
  if (!result.ok) throw new Error(result.error.message);
  return result.value as never;
};

export interface VerifyRequest {
  readonly file: string;
  /**
   * Факты источника на момент снимка (вызов из `runBackup`: копия ещё не записана). Без них проверяется только копия,
   * записанная в `meta` (`backup_last_file`): её SHA-256 обязан совпасть с записанным (а он снят при проверке чисел строк),
   * схема и `instance_uuid` сверяются с текущим источником. Незаписанная копия без ожидаемых значений — `not_recorded`.
   */
  readonly expected?: SnapshotFacts;
  /** Запись каталога проверенных копий для выбранного снимка. */
  readonly recorded?: { readonly file: string; readonly sha256: string };
  /** Только для страховочного снимка текущей базы перед восстановлением. */
  readonly keepDamagedJournal?: boolean;
}

export interface VerifyReport extends SnapshotFacts {
  readonly damaged?: true;
  readonly file: string;
  readonly sha256: string;
  readonly size: number;
}

/** Признаки закрытого ключа в любых данных (PEM/OpenSSH/PGP): ищутся в байтах копии всегда. */
const KEY_MARKERS = ["PRIVATE KEY-----", "PRIVATE KEY BLOCK-----"] as const;

const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** Имена пользовательских таблиц схемы (`main` или `bk`). */
function userTables(rows: RowReader, schema: "main" | typeof BACKUP_ALIAS): string[] {
  return rows<{ name: string }>(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`).map((r) => r.name);
}

function countRows(rows: RowReader, schema: string, tables: readonly string[]): Record<string, number> {
  // Без прототипа: имена таблиц приходят из схемы базы, `__proto__`, `constructor` и т. п. — обычные ключи (T563-02).
  const counts: Record<string, number> = Object.create(null);
  for (const table of tables) counts[table] = rows<{ n: number }>(`SELECT COUNT(*) AS n FROM ${schema}.${quote(table)}`)[0]?.n ?? 0;
  return counts;
}

function readIdentity(rows: RowReader, schema: string): { schemaVersion: number; instanceUuid: string } | null {
  const found = rows<{ key: string; value: string }>(`SELECT key, value FROM ${schema}.meta WHERE key IN ('schema_version', 'instance_uuid')`);
  const version = found.find((r) => r.key === "schema_version")?.value;
  const uuid = found.find((r) => r.key === "instance_uuid")?.value;
  if (version === undefined || uuid === undefined || !/^\d+$/.test(version)) return null;
  return { schemaVersion: Number(version), instanceUuid: uuid };
}

/** Факты источника: версия схемы, идентичность, число строк. `null` — источник не читается (нет meta или идентичности). */
export function readSourceFacts(reader: SqlReader): SnapshotFacts | null {
  try {
    const rows = mainRows(reader);
    const identity = readIdentity(rows, "main");
    if (identity === null) return null;
    return { ...identity, counts: countRows(rows, "main", userTables(rows, "main")) };
  } catch {
    return null;
  }
}

const CHANGED = "Файл копии был подменён во время проверки: результат отвергнут. Повторите проверку.";

interface Located {
  readonly file: string;
  readonly info: FileInfo;
}

/** Шаги 1–3: путь вне плагина (лексика и ссылки в каталогах), `lstat` (обычный файл, одна ссылка), реальный путь вне плагина. Файл не открывается. */
function locateCopy(deps: BackupDeps, path: string): BackupResult<Located> {
  const { files } = deps;
  const placed = checkOutsidePlugin(path, deps.pluginDirs, files);
  if (!placed.ok) return placed;
  const file = placed.value;
  const info = files.inspect(file);
  if (info.kind === "missing") return backupFail("file_missing", "Файла резервной копии нет: проверять нечего. Подключение копии не вызывалось, пустой файл не создан.");
  if (info.kind !== "file" || info.nlink !== 1) {
    return backupFail("file_not_regular", "Копия должна быть обычным файлом с одной ссылкой, не символической и не жёсткой ссылкой на другой файл. Файл не открывался.");
  }
  const real = files.realFile(file);
  if (real === null) return backupFail("file_missing", "Файла резервной копии нет: проверять нечего.");
  const realPlaced = checkOutsidePlugin(real, deps.pluginDirs, files);
  return realPlaced.ok ? backupOk({ file, info }) : realPlaced;
}

interface Reference {
  readonly source: SnapshotFacts;
  readonly recorded: { file: string; sha256: string } | null;
}

/** С чем сверять копию: с фактами снимка (вызов из `runBackup`) либо с записью в `meta` и текущим источником. */
function referenceFor(deps: BackupDeps, request: VerifyRequest, file: string): BackupResult<Reference> {
  if (request.expected !== undefined) return backupOk({ source: request.expected, recorded: null });
  const recorded = request.recorded ?? readRecorded(deps.port);
  if (recorded === null || recorded.file !== baseName(file)) {
    return backupFail("not_recorded", "Эта копия не записана в базе как проверенная: без ожидаемых значений её не с чем сверять. Сделайте копию заново или передайте факты снимка.");
  }
  const source = readSourceFacts(deps.port);
  if (source === null) return backupFail("source_unreadable", "Рабочая база не читается (нет версии схемы или идентичности экземпляра): копию не с чем сверять.");
  return backupOk({ source, recorded });
}

/** Подключает копию, проверяет её и ВСЕГДА отключает; сбой отключения — `detach_failed` с исходной причиной в тексте. */
interface CheckedCopy {
  readonly counts: Record<string, number>;
  readonly damaged?: true;
}

function checkCopy(deps: BackupDeps, located: Located, source: SnapshotFacts, request: VerifyRequest): BackupResult<CheckedCopy> {
  const { file, info } = located;
  try {
    deps.backup.attach(file);
  } catch {
    return backupFail("unreadable", "Файл копии не открывается как база данных SQLite: он повреждён или обрезан.");
  }
  let checked: BackupResult<CheckedCopy>;
  try {
    checked = checkAttached(deps, source, request);
    // Окно между шагом 2 и открытием файла SQLite закрыть нельзя (подключение принимает только путь), поэтому после него путь
    // перепроверяется: тот же inode, обычный файл, одна ссылка, реальный путь вне плагина. Подмена → отказ и отключение копии.
    if (checked.ok && !sameFile(deps, file, info.identity)) checked = backupFail("file_changed", CHANGED);
  } catch {
    checked = backupFail("unreadable", "Файл копии открылся, но читается с ошибкой: он повреждён или обрезан.");
  }
  try {
    deps.backup.detach();
  } catch {
    const cause = checked.ok ? "" : ` Исходная причина: ${checked.error.message}`;
    return backupFail("detach_failed", `Копию не удалось отключить от рабочей базы: перезапустите плагин.${cause}`);
  }
  return checked;
}

/** SHA-256 и поиск секретов берутся только у того самого файла (inode проверяется при открытии, ссылки не раскрываются). */
function fingerprint(deps: BackupDeps, located: Located, recorded: Reference["recorded"]): BackupResult<string> {
  const { file, info } = located;
  let sha256: string;
  try {
    sha256 = deps.files.sha256(file, info.identity);
  } catch {
    return backupFail("file_changed", CHANGED);
  }
  if (recorded !== null && sha256 !== recorded.sha256) {
    return backupFail("sha_mismatch", "Контрольная сумма копии не совпала с записанной при проверке: файл изменён после создания. Копия не принята.");
  }
  const needles = [...KEY_MARKERS, ...(deps.forbiddenLiterals?.() ?? [])];
  let found: readonly number[];
  try {
    found = deps.files.scan(file, info.identity, needles);
  } catch {
    return backupFail("file_changed", CHANGED);
  }
  if (found.length > 0) {
    return backupFail("contains_secret", "В содержимом копии найдены секреты или признаки закрытого ключа: секреты не должны попадать в базу и копию.");
  }
  return backupOk(sha256);
}

export function verifyBackup(deps: BackupDeps, request: VerifyRequest): BackupResult<VerifyReport> {
  const located = locateCopy(deps, request.file);
  if (!located.ok) return located;
  const reference = referenceFor(deps, request, located.value.file);
  if (!reference.ok) return reference;
  const { source, recorded } = reference.value;
  const checked = checkCopy(deps, located.value, source, request);
  if (!checked.ok) return checked;
  const sha256 = fingerprint(deps, located.value, recorded);
  if (!sha256.ok) return sha256;
  const { file } = located.value;
  return backupOk({ file, schemaVersion: source.schemaVersion, instanceUuid: source.instanceUuid, ...checked.value, sha256: sha256.value, size: deps.files.size(file) });
}

const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** Запись о последней проверенной копии: имя и SHA-256; пустое значение — записи нет (fail-closed). */
function readRecorded(reader: SqlReader): { file: string; sha256: string } | null {
  try {
    const rows = reader.all<{ key: string; value: string }>("SELECT key, value FROM meta WHERE key IN ('backup_last_file', 'backup_last_sha256')");
    const file = rows.find((r) => r.key === "backup_last_file")?.value;
    const sha256 = rows.find((r) => r.key === "backup_last_sha256")?.value;
    return file && sha256 ? { file, sha256 } : null;
  } catch {
    return null;
  }
}

function sameFile(deps: BackupDeps, file: string, identity: string): boolean {
  const now = deps.files.inspect(file);
  if (now.kind !== "file" || now.nlink !== 1 || now.identity !== identity) return false;
  const real = deps.files.realFile(file);
  return real !== null && checkOutsidePlugin(real, deps.pluginDirs, deps.files).ok;
}

/** Читатель журнала копии использует те же запросы и проверку, что и рабочая база. */
function journalOk(rows: RowReader): boolean {
  const legacy = rows(`SELECT name FROM pragma_table_info('event', '${BACKUP_ALIAS}') WHERE name = 'hash_format'`).length === 0;
  const all: RowReader = (sql, params) => {
    const qualified = sql.replace(/FROM (event|meta)\b/, `FROM ${BACKUP_ALIAS}.$1`);
    // До миграции 0012 все записи имеют первый формат.
    const query = legacy ? qualified.replace(/\bhash_format\b(?=,)/, "1 AS hash_format").replace("AND hash_format = ?", "AND 1 = ?") : qualified;
    return rows(query, params);
  };
  const reader: SqlReader = { all, get: (sql, params) => all(sql, params)[0] as never };
  return verifyJournal({ read: (fn) => fn(reader) }, { full: true }).ok;
}

/** Проверки подключённой копии; успех несёт числа строк копии. */
function checkAttached(deps: BackupDeps, source: SnapshotFacts, request: VerifyRequest): BackupResult<CheckedCopy> {
  const rows = copyRows(deps.backup);
  const integrity = rows<{ integrity_check: string }>(`SELECT integrity_check FROM pragma_integrity_check(NULL, '${BACKUP_ALIAS}')`);
  if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok") {
    return backupFail("integrity_failed", "Проверка целостности копии (integrity_check) не прошла: копия повреждена.");
  }
  const identity = readIdentity(rows, BACKUP_ALIAS);
  if (identity === null) return backupFail("unreadable", "В копии нет версии схемы или идентичности экземпляра: это не копия базы Империума.");
  if (identity.schemaVersion !== source.schemaVersion || identity.instanceUuid !== source.instanceUuid) {
    return backupFail("meta_mismatch", "Версия схемы или идентичность экземпляра в копии не совпадают с рабочей базой: это копия другой базы или другой версии.");
  }
  // Быстрый отказ по имени (перечень общий с вымарыванием); основная проверка — по содержимому (`scan` ниже).
  const secretKeys = rows<{ key: string }>(`SELECT key FROM ${BACKUP_ALIAS}.meta`).filter((r) => isSecretMetaKey(r.key));
  if (secretKeys.length > 0) {
    return backupFail("contains_secret", "В копии есть записи, похожие на секреты (ключи, пароли, токены): секреты не должны попадать в базу и копию.");
  }
  const tables = userTables(rows, BACKUP_ALIAS);
  const compareCounts = request.expected !== undefined;
  const damaged = tables.includes("event") ? !journalOk(rows) : tables.includes("_bb_migrations");
  if (damaged && (!compareCounts || !request.keepDamagedJournal)) {
    return backupFail("journal_invalid", "Цепочка журнала в резервной копии повреждена.");
  }
  const counted = compareCounts ? Object.keys(source.counts) : tables;
  const counts = countRows(rows, BACKUP_ALIAS, counted);
  if (compareCounts) {
    const wrong = counted.filter((t) => counts[t] !== source.counts[t]);
    if (wrong.length > 0) {
      const list = wrong.map((t) => `${t}: в копии ${counts[t]}, в базе ${source.counts[t]}`).join("; ");
      return backupFail("counts_mismatch", `Число строк в копии не совпало с базой на момент снимка (${list}).`);
    }
  }
  return backupOk(damaged ? { counts, damaged: true } : { counts });
}
