import type { BackupPreview, BackupStatus } from "../../core/backup/model.ts";

type Access = "checking" | "allowed" | "denied";

export type BackupSnapshot = Pick<BackupPreview, "snapshotId" | "capturedAt">;

type SnapshotList =
  | { status: "loading" | "error" }
  | { status: "ready"; value: readonly BackupSnapshot[] };

type GitStatus =
  | { state: "unavailable" | "ready" }
  | { state: "synced" | "failed"; snapshotId: string };

type RestoreTarget =
  | { state: "unavailable" | "occupied" }
  | { state: "empty"; id: string; label: string };

export type BackupScreenProps = { access: Exclude<Access, "allowed"> } | {
  access: "allowed";
  /** Снимки в порядке от новых к старым. */
  snapshots: SnapshotList;
  status: Exclude<BackupStatus, { state: "saved" }> | Pick<Extract<BackupStatus, { state: "saved" }>, "state" | "snapshotId" | "notes">;
  git: GitStatus;
  /** Хост допускает только отдельный от рабочего профиль и проверяет его пустоту при записи. */
  target: RestoreTarget;
  /** Хост обновляет список и статус после сохранения или повтора. */
  save(): Promise<void>;
  retry(): Promise<void>;
  /** Хост обновляет Git-статус для снимка после попытки отправки. */
  sync(snapshotId: string): Promise<void>;
  preview(snapshotId: string): Promise<BackupPreview>;
  /** targetId — непрозрачный идентификатор профиля, предоставленный хостом. */
  restore(snapshotId: string, targetId: string): Promise<void>;
  /** Хост проверяет доступ и открывает профиль по его непрозрачному идентификатору. */
  openRestored(targetId: string): Promise<void>;
};
