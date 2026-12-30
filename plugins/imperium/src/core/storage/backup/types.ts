// Общие типы резервной копии (P8-02, ADR-0002 §4). Ядро не видит файловой системы: всё, что нужно от неё, — порт ниже;
// реализация — src/adapters/bb/backup.ts. Саму базу копирует и проверяет SQLite, но операторы копирования (`VACUUM INTO`,
// `ATTACH`, `DETACH`) и чтение подключённой копии идут только через узкий порт `BackupSqlPort` (P8-02d, ADR-0002 §4):
// закрытый перечень шаблонов, путь — параметром. Остальное (чтение рабочей базы, запись `meta`) — `SqlPort`.
import type { SafeModeReason } from "../safe-mode.ts";
import type { SqlParams, SqlPort, SqlValue, StorageResult } from "../sql-port.ts";

/** Что `lstat` говорит о пути (ссылка не раскрывается). `identity` — устройство и inode, по ним ловится подмена. */
export interface FileInfo {
  readonly kind: "file" | "symlink" | "directory" | "other" | "missing";
  readonly nlink: number;
  readonly identity: string;
}

/** Файловые операции над КОПИЕЙ и её каталогом. `data.db` и любой файл внутри каталога плагина этим портом не открываются. */
export interface BackupFilesPort {
  /** Реальный путь существующего каталога (ссылки раскрыты) или `null`, если каталога нет. */
  realDirectory(path: string): string | null;
  /** Реальный путь существующего файла или каталога (все ссылки раскрыты, включая последний компонент) или `null`. Файл не открывается. */
  realFile(path: string): string | null;
  /** `lstat`: ничего не открывает и ссылок не раскрывает. */
  inspect(path: string): FileInfo;
  /** Файловая система каталога различает регистр имён? `true` — НЕ различает (macOS APFS по умолчанию); не удалось определить — `true` (осторожно). */
  caseInsensitive(path: string): boolean;
  /**
   * Ищет в содержимом файла копии байтовые последовательности (UTF-8) и возвращает индексы найденных; пустые иглы пропускаются.
   * Открывает файл так же, как `sha256` (без перехода по ссылке, с проверкой `identity`).
   */
  scan(path: string, identity: string, needles: readonly string[]): readonly number[];
  /** Права каталога (младшие 9 бит) или `null`, если каталога нет. */
  directoryMode(path: string): number | null;
  /** Создаёт каталог со всеми родителями с правами `mode`; существующие каталоги не меняются. */
  makeDirectory(path: string, mode: number): void;
  /** Резервирует пустой файл с правами 0600. Уже существующий файл не трогает. */
  reserve?(path: string): void;
  /** Права файла копии 0600. */
  restrictFile(path: string): void;
  exists(path: string): boolean;
  size(path: string): number;
  /**
   * SHA-256 файла, строчные шестнадцатеричные цифры. Открывает файл без перехода по ссылке и только если его `identity`
   * равна переданной (иначе исключение): подмена после проверки не приводит к чтению чужого файла.
   */
  sha256(path: string, identity: string): string;
  /** Удаляет файл копии; отсутствие файла — не ошибка. */
  remove(path: string): void;
}

/**
 * Узкий порт копии: единственный путь к `VACUUM INTO`, `ATTACH`, `DETACH` и к чтению подключённой копии. Реализация держит
 * закрытый перечень шаблонов; произвольный оператор до базы не доходит. Сбой самой базы — исключение (как у `SqlPort`).
 */
export interface BackupSqlPort {
  /** `VACUUM INTO ?` — копия рабочей базы в файл `path` (только параметром). */
  vacuumInto(path: string): void;
  /** `ATTACH DATABASE ? AS bk` — подключает файл копии к живому handle под единственным псевдонимом. */
  attach(path: string): void;
  /** `DETACH DATABASE bk`. */
  detach(): void;
  /**
   * Чтение подключённой копии: только `SELECT … FROM bk.<таблица>` и `pragma_*` для `bk`. Иной оператор — `invalid_argument`,
   * база не вызывается.
   */
  readBackup<T = Record<string, SqlValue>>(sql: string, params?: SqlParams): StorageResult<T[]>;
}

export interface BackupDeps {
  /** Порт хоста: тот же handle, что у плагина (`bb.storage.database()`), второго открытия `data.db` нет. Операторов копии через него нет. */
  readonly port: SqlPort;
  /** Узкий порт копии над тем же handle (P8-02d). */
  readonly backup: BackupSqlPort;
  readonly files: BackupFilesPort;
  readonly now: () => number;
  /** Настройка `backup.path`: абсолютный каталог вне каталога плагина. */
  readonly backupPath: string;
  /** Каталоги плагина (данные и `files/`), известные адаптеру; пусто — «вне плагина» проверить нечем. */
  readonly pluginDirs: readonly string[];
  /** Текущая причина безопасного режима (`SafeModeState.current`); читается при каждом решении о записи. */
  readonly safeMode: () => SafeModeReason | null;
  /**
   * Значения, которых в копии быть не должно (секреты из секретного хранилища, содержимое файла ключа узла): копия проверяется
   * по содержимому, а не по перечню имён. Значения наружу не попадают. Нет списка — только признаки закрытого ключа (PEM).
   */
  readonly forbiddenLiterals?: () => readonly string[];
}

/** Что известно о базе в момент снимка: сверяется с копией. */
export interface SnapshotFacts {
  readonly schemaVersion: number;
  readonly instanceUuid: string;
  /** Число строк каждой пользовательской таблицы. */
  readonly counts: Readonly<Record<string, number>>;
}

export interface BackupRecord extends SnapshotFacts {
  /** Страховочный снимок с повреждённой цепочкой журнала. */
  readonly damaged?: true;
  readonly file: string;
  readonly name: string;
  readonly sha256: string;
  readonly size: number;
  readonly verifiedAt: number;
  /** Версия заблокированной `breaking`-группы, для которой выдано разрешение (вычисляет ядро); `null` — разрешения нет. */
  readonly forVersion: number | null;
  /** Некритичные замечания: `directory_mode_wide` — каталог копий шире 0700 (не менялся). */
  readonly warnings: readonly "directory_mode_wide"[];
  /** `false` — копия сделана и проверена, но запись в `meta` запрещена безопасным режимом. */
  readonly recorded: boolean;
}

export type BackupErrorCode =
  | "path_not_absolute"
  | "path_inside_plugin"
  | "plugin_dir_unknown"
  | "source_unreadable"
  | "file_exists"
  | "copy_failed"
  | "file_missing"
  | "unreadable"
  | "integrity_failed"
  | "journal_invalid"
  | "meta_mismatch"
  | "counts_mismatch"
  | "contains_secret"
  | "detach_failed"
  | "record_failed"
  | "not_recorded"
  | "sha_mismatch"
  | "file_not_regular"
  | "file_changed"
  | "restore_active"
  | "restore_failed";

export interface BackupError {
  readonly code: BackupErrorCode;
  /** Сообщение для владельца, по-русски. Содержимого базы не несёт: только имена таблиц и числа. */
  readonly message: string;
  /** Причина отказа проверки значения `backup_*` (`validateBackupMeta`); только у `record_failed` по этой причине. */
  readonly reason?: "meta_backup_key" | "meta_backup_value";
}

export type BackupResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: BackupError };

export const backupFail = (code: BackupErrorCode, message: string, reason?: BackupError["reason"]): BackupResult<never> => ({
  ok: false,
  error: reason === undefined ? { code, message } : { code, message, reason },
});
export const backupOk = <T>(value: T): BackupResult<T> => ({ ok: true, value });

/** Псевдоним, под которым копия подключается к живому handle. Единственный. */
export const BACKUP_ALIAS = "bk";
