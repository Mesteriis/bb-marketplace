import { createElement as h, useLayoutEffect, useRef, useState } from "react";
import type { BackupPreview } from "../../core/backup/model.ts";
import type { BackupScreenProps, BackupSnapshot } from "./contract.ts";
import { RestoreDialog } from "./restore-dialog.ts";
import "./screen.css";

export type { BackupScreenProps, BackupSnapshot } from "./contract.ts";

type AllowedProps = Extract<BackupScreenProps, { access: "allowed" }>;
type Run = (work: () => Promise<void>, onError: () => void) => Promise<void>;

const closed = "Доступ к резервным копиям Ledger закрыт.";
const emptySnapshots: readonly BackupSnapshot[] = [];
const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short" });
const number = new Intl.NumberFormat("ru-RU");
const bytes = new Intl.NumberFormat("ru-RU", { style: "unit", unit: "byte" });

const saveErrors = {
  key: "Ключ резервирования недоступен. Проверьте настройки Ledger.",
  size: "Снимок превышает допустимый размер.",
  snapshot: "Не удалось получить целостный снимок данных.",
  vault: "Не удалось сохранить снимок в локальном Git.",
};

function gitStatus(git: AllowedProps["git"], id: string, canSync: boolean) {
  if (git.state === "unavailable") return "Приватный Git для синхронизации не настроен или не подтверждён.";
  if (!id) return "Для синхронизации нужен сохранённый снимок.";
  if (git.state === "synced" && git.snapshotId === id) return "Снимок синхронизирован с Git.";
  if (git.state === "failed" && git.snapshotId === id) return "Не удалось синхронизировать снимок с Git.";
  return canSync ? "Снимок сохранён локально и готов к синхронизации."
    : "Отправить можно последний успешно сохранённый снимок.";
}

function formatDate(value: string) {
  const instant = new Date(value);
  return Number.isNaN(instant.getTime()) ? "Дата неизвестна" : date.format(instant);
}

export function BackupScreen(props: BackupScreenProps) {
  if (props.access !== "allowed") {
    return props.access === "checking" ? h("p", { role: "status" }, "Проверка доступа…")
      : h("p", { role: "alert" }, closed);
  }
  return h(BackupWorkspace, props);
}

function BackupWorkspace(props: AllowedProps) {
  const [selection, select] = useState("");
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const [restoredTo, setRestoredTo] = useState<string | null>(null);
  const snapshotField = useRef<HTMLSelectElement>(null);
  const focusSnapshot = useRef(false);
  const lock = useRef(false);

  const run: Run = async (work, onError) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      onError();
      if (typeof error === "object" && error !== null && "code" in error && error.code === "forbidden") {
        setDenied(true);
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const { snapshots, status, git, target } = props;
  const items = snapshots.status === "ready" ? snapshots.value : emptySnapshots;
  const id = items.find(item => item.snapshotId === selection)?.snapshotId ?? items[0]?.snapshotId ?? "";
  useLayoutEffect(() => {
    if (focusSnapshot.current) {
      focusSnapshot.current = false;
      snapshotField.current?.focus();
    }
  }, [id]);

  if (denied) return h("p", { role: "alert" }, closed);
  return h("div", { className: "ledger-backup" },
    h("p", { className: "ledger-backup-intro" }, "Рабочая база хранится локально. В приватный Git отправляются только зашифрованные копии."),
    h(BackupCards, {
      ...props, items, id, snapshotField, busy, run, restoredTo, onRestored: setRestoredTo,
      select: (next: string) => {
        if (next === id) return;
        focusSnapshot.current = true;
        select(next);
      },
      key: JSON.stringify([
        id, snapshots.status, target.state, target.state === "empty" ? target.id : null,
        status.state === "failed" ? [status.snapshotId, status.code] : null,
        git.state === "failed" ? git.snapshotId : null,
      ]),
    }),
  );
}

function BackupCards({
  items, id, select, snapshotField, busy, run, restoredTo, onRestored,
  snapshots, status, git, target, save, retry, sync, preview, restore, openRestored,
}: AllowedProps & {
  items: readonly BackupSnapshot[];
  id: string;
  select(id: string): void;
  snapshotField: React.Ref<HTMLSelectElement>;
  restoredTo: string | null;
  onRestored(targetId: string): void;
  busy: boolean;
  run: Run;
}) {
  const [checked, setChecked] = useState<BackupPreview | null>(null);
  const [dialog, setDialog] = useState(false);
  const [error, setError] = useState("");
  const restored = target.state === "empty" && target.id === restoredTo;

  function perform(work: () => Promise<void>, failure: string) {
    return run(async () => {
      setError("");
      setChecked(null);
      await work();
    }, () => {
      setChecked(null);
      setDialog(false);
      setError(failure);
    });
  }

  function verify() {
    void perform(async () => {
      const result = await preview(id);
      if (result.snapshotId !== id) throw new Error("Снимок предпросмотра изменился.");
      setChecked(result);
    }, "Проверка копии не пройдена.");
  }

  function restoreConfirmed() {
    if (busy || !dialog || checked?.snapshotId !== id || target.state !== "empty" || restored) return;
    void perform(async () => {
      await restore(id, target.id);
      setDialog(false);
      onRestored(target.id);
    }, "Не удалось восстановить копию. Проверьте её заново.");
  }

  const retryable = status.state === "failed" && status.retry;
  const saving = status.state === "running";
  const canSync = Boolean(id) && status.state === "saved" && status.snapshotId === id && git.state !== "unavailable";
  const synced = git.state === "synced" && git.snapshotId === id;
  const canRestore = checked?.snapshotId === id && target.state === "empty" && !restored && !busy;
  const action = (label: string, handler: () => void, disabled: boolean, primary = false) =>
    h("button", { type: "button", onClick: handler, disabled, className: primary ? "ledger-backup-primary" : undefined }, label);

  return h("div", null,
    error && h("p", { className: "ledger-backup-error", role: "alert" }, error),
    h("div", { className: "ledger-backup-grid" },
      h("section", { className: "ledger-backup-card", "aria-label": "Снимки и синхронизация" },
        h("h2", null, "Резервные снимки"),
        snapshots.status === "loading" && h("p", { role: "status" }, "Загрузка списка снимков…"),
        snapshots.status === "error" && h("p", { role: "alert" }, "Не удалось загрузить список снимков."),
        snapshots.status === "ready" && (items.length
          ? h("label", { className: "ledger-backup-field" }, "Снимок",
            h("select", {
              ref: snapshotField, value: id, disabled: busy,
              onChange: (event: React.ChangeEvent<HTMLSelectElement>) => select(event.currentTarget.value),
            }, items.map(item => h("option", { key: item.snapshotId, value: item.snapshotId },
              formatDate(item.capturedAt), " · ", item.snapshotId))),
          )
          : h("p", null, "Снимков пока нет.")),
        id && h("span", { className: "ledger-backup-badge" }, "Зашифрована"),
        h("div", { className: "ledger-backup-actions" },
          action(retryable ? "Повторить сохранение" : "Создать зашифрованную копию", () => {
            void perform(retryable ? retry : save, "Не удалось сохранить зашифрованную копию.");
          }, busy || saving, true),
          action("Проверить копию", verify, busy || !id),
        ),
        saving && h("p", { role: "status" }, "Сохранение зашифрованной копии…"),
        status.state === "saved" && h("p", { role: "status" }, "Зашифрованная копия сохранена локально."),
        status.state === "failed" && h("p", { role: "alert" }, saveErrors[status.code]),
        checked && h("div", { className: "ledger-backup-row", role: "status" },
          h("strong", null, "Проверка пройдена."),
          h("p", null, formatDate(checked.capturedAt), " · ", bytes.format(checked.bytes),
            " · Записей: ", number.format(Object.values(checked.counts).reduce((total, count) => total + count, 0))),
        ),
        h("div", { className: "ledger-backup-row" },
          h("h3", null, "Git-синхронизация"),
          h("p", { role: "status" }, gitStatus(git, id, canSync)),
          action("Синхронизировать с Git", () => {
            void perform(() => sync(id), "Не удалось синхронизировать снимок с Git.");
          }, busy || !canSync || synced),
        ),
      ),
      h("section", { className: "ledger-backup-card", "aria-label": "Безопасное восстановление" },
        h("h2", null, "Безопасное восстановление"),
        h("p", null, "Восстановите проверенную копию в отдельный локальный профиль. Рабочая база останется доступной."),
        target.state === "occupied" && h("p", null, "Целевой профиль содержит данные. Выберите отдельный пустой профиль."),
        target.state === "unavailable" && h("p", null, "Для восстановления нужен отдельный пустой профиль."),
        target.state === "empty" && h("p", null, "Целевой профиль: ", h("strong", null, target.label)),
        restoredTo && h("p", { role: "status" }, "Копия восстановлена в отдельный профиль."),
        h("div", { className: "ledger-backup-actions" },
          restoredTo && action("Открыть восстановленную копию", () => {
            void perform(() => openRestored(restoredTo), "Не удалось открыть восстановленную копию.");
          }, busy, true),
          action("Подготовить восстановление", () => setDialog(true), !canRestore),
        ),
        dialog && target.state === "empty" && h(RestoreDialog, {
          target: target.label, busy, onCancel: () => setDialog(false), onRestore: restoreConfirmed,
        }),
      ),
    ),
  );
}
