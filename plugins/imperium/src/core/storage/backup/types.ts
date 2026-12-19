// Общие типы резервной копии (P8-02, ADR-0002 §4). Ядро не видит файловой системы: всё, что нужно от неё, — порт ниже;
// реализация — src/adapters/bb/backup.ts. Саму базу копирует и проверяет SQLite через `SqlPort` (VACUUM INTO, ATTACH).
import type { SafeModeReason } from "../safe-mode.ts";
import type { SqlPort } from "../sql-port.ts";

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

export interface BackupDeps {
  /** Порт хоста: тот же handle, что у плагина (`bb.storage.database()`), второго открытия `data.db` нет. */
  readonly port: SqlPort;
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
  | "meta_mismatch"
  | "counts_mismatch"
  | "contains_secret"
  | "detach_failed"
  | "record_failed"
  | "not_recorded"
  | "sha_mismatch"
  | "file_not_regular"
  | "file_changed";

export interface BackupError {
  readonly code: BackupErrorCode;
  /** Сообщение для владельца, по-русски. Содержимого базы не несёт: только имена таблиц и числа. */
  readonly message: string;
}

export type BackupResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: BackupError };

export const backupFail = (code: BackupErrorCode, message: string): BackupResult<never> => ({ ok: false, error: { code, message } });
export const backupOk = <T>(value: T): BackupResult<T> => ({ ok: true, value });

/** Псевдоним, под которым копия подключается к живому handle. Единственный. */
export const BACKUP_ALIAS = "bk";
