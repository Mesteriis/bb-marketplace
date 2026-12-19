// Проверка копии (P8-02, ADR-0002 §4, S-04): копия подключается к ЖИВОМУ handle через `ATTACH DATABASE … AS bk` — тот же
// хостовый драйвер и процесс, второго открытия базы нет. Затем `PRAGMA bk.integrity_check`, сверка `schema_version`,
// `instance_uuid` и числа строк с источником на момент снимка, `DETACH`, SHA-256 файла.
// Всё синхронно: между снимком и проверкой никакая запись плагина не вклинивается. Содержимое строк в сообщения не попадает.
import type { SqlReader } from "../sql-port.ts";
import { checkOutsidePlugin } from "./paths.ts";
import {
  BACKUP_ALIAS, backupFail, backupOk, type BackupDeps, type BackupResult, type SnapshotFacts,
} from "./types.ts";

export interface VerifyRequest {
  readonly file: string;
  /**
   * Факты источника на момент снимка (вызов из `runBackup`: копия ещё не записана). Без них проверяется только копия,
   * записанная в `meta` (`backup_last_file`): её SHA-256 обязан совпасть с записанным (а он снят при проверке чисел строк),
   * схема и `instance_uuid` сверяются с текущим источником. Незаписанная копия без ожидаемых значений — `not_recorded`.
   */
  readonly expected?: SnapshotFacts;
}

export interface VerifyReport extends SnapshotFacts {
  readonly file: string;
  readonly sha256: string;
  readonly size: number;
}

/**
 * Ключи `meta`, похожие на секреты: быстрый отказ по имени. Это НЕ основная проверка: она по содержимому (`scan` ниже),
 * потому что секрет может лежать под любым именем и в любой таблице.
 */
const SECRET_KEY = /(secret|private|passw|token|gw_key|api_key|node_key|signing_key|credential|seed|mnemonic|cert_pem|hmac|_key\b)/i;

/** Признаки закрытого ключа в любых данных (PEM/OpenSSH/PGP): ищутся в байтах копии всегда. */
const KEY_MARKERS = ["PRIVATE KEY-----", "PRIVATE KEY BLOCK-----"] as const;

const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** Имена пользовательских таблиц схемы (`main` или `bk`). */
function userTables(reader: SqlReader, schema: "main" | typeof BACKUP_ALIAS): string[] {
  return reader
    .all<{ name: string }>(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`)
    .map((r) => r.name);
}

function countRows(reader: SqlReader, schema: string, tables: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const table of tables) counts[table] = reader.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${schema}.${quote(table)}`)?.n ?? 0;
  return counts;
}

function readIdentity(reader: SqlReader, schema: string): { schemaVersion: number; instanceUuid: string } | null {
  const rows = reader.all<{ key: string; value: string }>(`SELECT key, value FROM ${schema}.meta WHERE key IN ('schema_version', 'instance_uuid')`);
  const version = rows.find((r) => r.key === "schema_version")?.value;
  const uuid = rows.find((r) => r.key === "instance_uuid")?.value;
  if (version === undefined || uuid === undefined || !/^\d+$/.test(version)) return null;
  return { schemaVersion: Number(version), instanceUuid: uuid };
}

/** Факты источника: версия схемы, идентичность, число строк. `null` — источник не читается (нет meta или идентичности). */
export function readSourceFacts(reader: SqlReader): SnapshotFacts | null {
  try {
    const identity = readIdentity(reader, "main");
    if (identity === null) return null;
    return { ...identity, counts: countRows(reader, "main", userTables(reader, "main")) };
  } catch {
    return null;
  }
}

export function verifyBackup(deps: BackupDeps, request: VerifyRequest): BackupResult<VerifyReport> {
  const { port, files } = deps;
  // 1. Путь до любого обращения к файлу: лексика и раскрытие ссылок в каталогах.
  const placed = checkOutsidePlugin(request.file, deps.pluginDirs, files);
  if (!placed.ok) return placed;
  const file = placed.value;
  // 2. `lstat`: файла нет, ссылка, не обычный файл, жёсткая ссылка (inode мог бы быть и файлом плагина) — отказ, файл не открывался.
  const info = files.inspect(file);
  if (info.kind === "missing") return backupFail("file_missing", "Файла резервной копии нет: проверять нечего. ATTACH не вызывался, пустой файл не создан.");
  if (info.kind !== "file" || info.nlink !== 1) {
    return backupFail("file_not_regular", "Копия должна быть обычным файлом с одной ссылкой, не символической и не жёсткой ссылкой на другой файл. Файл не открывался.");
  }
  // 3. Реальный путь самого файла (последний компонент тоже) вне каталога плагина.
  const real = files.realFile(file);
  if (real === null) return backupFail("file_missing", "Файла резервной копии нет: проверять нечего.");
  const realPlaced = checkOutsidePlugin(real, deps.pluginDirs, files);
  if (!realPlaced.ok) return realPlaced;
  const recorded = request.expected === undefined ? readRecorded(port) : null;
  if (request.expected === undefined && (recorded === null || recorded.file !== baseName(file))) {
    return backupFail("not_recorded", "Эта копия не записана в базе как проверенная: без ожидаемых значений её не с чем сверять. Сделайте копию заново или передайте факты снимка.");
  }
  const source = request.expected ?? readSourceFacts(port);
  if (source === null) return backupFail("source_unreadable", "Рабочая база не читается (нет версии схемы или идентичности экземпляра): копию не с чем сверять.");

  try {
    port.run(`ATTACH DATABASE ? AS ${BACKUP_ALIAS}`, [file]);
  } catch {
    return backupFail("unreadable", "Файл копии не открывается как база данных SQLite: он повреждён или обрезан.");
  }
  let checked: BackupResult<Record<string, number>>;
  try {
    checked = checkAttached(deps, source, request.expected !== undefined);
    // Окно между шагом 2 и открытием файла SQLite закрыть нельзя (ATTACH принимает только путь), поэтому после него путь
    // перепроверяется: тот же inode, обычный файл, одна ссылка, реальный путь вне плагина. Подмена → отказ и DETACH.
    if (checked.ok && !sameFile(deps, file, info.identity)) {
      checked = backupFail("file_changed", "Файл копии был подменён во время проверки: результат отвергнут. Повторите проверку.");
    }
  } catch {
    checked = backupFail("unreadable", "Файл копии открылся, но читается с ошибкой: он повреждён или обрезан.");
  }
  try {
    port.run(`DETACH DATABASE ${BACKUP_ALIAS}`);
  } catch {
    const cause = checked.ok ? "" : ` Исходная причина: ${checked.error.message}`;
    checked = backupFail("detach_failed", `Копию не удалось отключить от рабочей базы: перезапустите плагин.${cause}`);
  }
  if (!checked.ok) return checked;
  // SHA-256 берётся только у того самого файла (inode проверяется при открытии, ссылки не раскрываются).
  let sha256: string;
  try {
    sha256 = files.sha256(file, info.identity);
  } catch {
    return backupFail("file_changed", "Файл копии был подменён во время проверки: результат отвергнут. Повторите проверку.");
  }
  if (recorded !== null && sha256 !== recorded.sha256) {
    return backupFail("sha_mismatch", "Контрольная сумма копии не совпала с записанной при проверке: файл изменён после создания. Копия не принята.");
  }
  const needles = [...KEY_MARKERS, ...(deps.forbiddenLiterals?.() ?? [])];
  let found: readonly number[];
  try {
    found = files.scan(file, info.identity, needles);
  } catch {
    return backupFail("file_changed", "Файл копии был подменён во время проверки: результат отвергнут. Повторите проверку.");
  }
  if (found.length > 0) {
    return backupFail("contains_secret", "В содержимом копии найдены секреты или признаки закрытого ключа: секреты не должны попадать в базу и копию.");
  }
  return backupOk({ file, schemaVersion: source.schemaVersion, instanceUuid: source.instanceUuid, counts: checked.value, sha256, size: files.size(file) });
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

/** Проверки подключённой копии; успех несёт числа строк копии. */
function checkAttached(deps: BackupDeps, source: SnapshotFacts, compareCounts: boolean): BackupResult<Record<string, number>> {
  const { port } = deps;
  const integrity = port.all<{ integrity_check: string }>(`PRAGMA ${BACKUP_ALIAS}.integrity_check`);
  if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok") {
    return backupFail("integrity_failed", "Проверка целостности копии (integrity_check) не прошла: копия повреждена.");
  }
  const identity = readIdentity(port, BACKUP_ALIAS);
  if (identity === null) return backupFail("unreadable", "В копии нет версии схемы или идентичности экземпляра: это не копия базы Империума.");
  if (identity.schemaVersion !== source.schemaVersion || identity.instanceUuid !== source.instanceUuid) {
    return backupFail("meta_mismatch", "Версия схемы или идентичность экземпляра в копии не совпадают с рабочей базой: это копия другой базы или другой версии.");
  }
  const secretKeys = port.all<{ key: string }>(`SELECT key FROM ${BACKUP_ALIAS}.meta`).filter((r) => SECRET_KEY.test(r.key));
  if (secretKeys.length > 0) {
    return backupFail("contains_secret", "В копии есть записи, похожие на секреты (ключи, пароли, токены): секреты не должны попадать в базу и копию.");
  }
  const tables = compareCounts ? Object.keys(source.counts) : userTables(port, BACKUP_ALIAS);
  const counts = countRows(port, BACKUP_ALIAS, tables);
  if (compareCounts) {
    const wrong = tables.filter((t) => counts[t] !== source.counts[t]);
    if (wrong.length > 0) {
      const list = wrong.map((t) => `${t}: в копии ${counts[t]}, в базе ${source.counts[t]}`).join("; ");
      return backupFail("counts_mismatch", `Число строк в копии не совпало с базой на момент снимка (${list}).`);
    }
  }
  return backupOk(counts);
}
