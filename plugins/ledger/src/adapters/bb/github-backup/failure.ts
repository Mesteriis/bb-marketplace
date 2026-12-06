// Why a nightly copy failed, as a safe machine code (and the size or the HTTP status where they explain it). Never the text
// of the error or of gh's output: it may carry a token, a path or an account.
import { z } from "zod";

export const backupFailureCode = z.enum([
  "snapshot", "too_large", "gh_missing", "gh_account", "gh_repository", "file", "upload", "verify", "timeout", "bad_response", "interrupted", "unknown",
]);
export type BackupFailureCode = z.output<typeof backupFailureCode>;
export const backupFailureReason = z.strictObject({
  code: backupFailureCode, sizeBytes: z.int().nonnegative().optional(), httpStatus: z.int().min(100).max(599).optional(),
  /** The limit a too large copy exceeded; absent in records of earlier versions (64 MiB of the Contents API). */
  limitBytes: z.int().positive().optional(),
});
export type BackupFailureReason = z.output<typeof backupFailureReason>;

export class BackupFailure extends Error {
  readonly code: BackupFailureCode;
  readonly sizeBytes?: number;
  readonly httpStatus?: number;
  readonly limitBytes?: number;

  constructor(code: BackupFailureCode, details: { sizeBytes?: number; httpStatus?: number; limitBytes?: number } = {}) {
    super(reasonText({ code, ...details }));
    this.name = "BackupFailure";
    this.code = code;
    if (details.sizeBytes !== undefined) this.sizeBytes = details.sizeBytes;
    if (details.httpStatus !== undefined) this.httpStatus = details.httpStatus;
    if (details.limitBytes !== undefined) this.limitBytes = details.limitBytes;
  }

  get reason(): BackupFailureReason {
    return { code: this.code, ...this.sizeBytes === undefined ? {} : { sizeBytes: this.sizeBytes },
      ...this.httpStatus === undefined ? {} : { httpStatus: this.httpStatus },
      ...this.limitBytes === undefined ? {} : { limitBytes: this.limitBytes } };
  }
}

const mib = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} МиБ`;
const limitText = (bytes: number | undefined) => bytes === undefined ? "64 МиБ" : bytes >= 1024 ** 3 - 1 ? `${Math.round(bytes / 1024 ** 3)} ГиБ` : mib(bytes);
/** What the owner reads on the screen and in the schedule's error. */
export function reasonText(reason: BackupFailureReason) {
  switch (reason.code) {
    case "snapshot": return "снимок базы не создан или не прошёл проверку целостности";
    case "too_large": return `снимок${reason.sizeBytes === undefined ? "" : ` ${mib(reason.sizeBytes)}`} больше предела ${limitText(reason.limitBytes)} для загрузки в GitHub`;
    case "gh_missing": return "команда gh не найдена в окружении фонового запуска";
    case "gh_account": return "gh не выдал токен учётной записи Mesteriis или вошёл другой учётной записью";
    case "gh_repository": return "репозиторий Mesteriis/ledger-backups недоступен или не приватный";
    case "file": return "не удалось прочитать или записать временный файл снимка";
    case "upload": return `GitHub не принял загрузку${reason.httpStatus ? ` (HTTP ${reason.httpStatus})` : ""}`;
    case "verify": return "загруженный в GitHub файл не совпал с локальным снимком по размеру или хешу SHA-256 — копия не принята";
    case "timeout": return "gh не ответил за 120 секунд";
    case "bad_response": return "GitHub ответил не так, как ожидалось";
    case "interrupted": return "запуск прерван";
    default: return "причина не распознана";
  }
}

/** The failure of a gh call at one step: a missing gh, a timeout, otherwise the step's own code with the HTTP status. */
export function ghFailure(error: unknown, step: BackupFailureCode): BackupFailure {
  if (error instanceof BackupFailure) return error;
  const own = (error ?? {}) as { code?: unknown; killed?: unknown; signal?: unknown; stderr?: unknown };
  if (own.code === "ENOENT") return new BackupFailure("gh_missing");
  if (own.code === "ETIMEDOUT" || own.killed === true) return new BackupFailure("timeout");
  const status = typeof own.stderr === "string" ? /HTTP (\d{3})/u.exec(own.stderr)?.[1] : undefined;
  return new BackupFailure(step, status ? { httpStatus: Number(status) } : {});
}
