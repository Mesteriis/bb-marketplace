import { useRef, useState } from "react";
import type { BackupPreview } from "../../core/backup/model.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Metrics } from "../kit/metrics.tsx";
import { Notice } from "../kit/notice.tsx";
import type { BackupScreenProps, BackupSnapshot } from "./contract.ts";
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

/** Local encrypted copies. `primary`: the screen's main action is creating one (not when another block owns it). */
export function BackupScreen(props: BackupScreenProps & { primary?: boolean }) {
  if (props.access !== "allowed") {
    return props.access === "checking" ? <p role="status">Проверка доступа…</p> : <Notice tone="error">{closed}</Notice>;
  }
  return <BackupWorkspace {...props} />;
}

function BackupWorkspace(props: AllowedProps & { primary?: boolean }) {
  const [selection, select] = useState("");
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const [restoredTo, setRestoredTo] = useState<string | null>(null);
  const lock = useRef(false);

  const run: Run = async (work, onError) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      onError();
      if (typeof error === "object" && error !== null && "code" in error && error.code === "forbidden") setDenied(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const { snapshots, status, git, target } = props;
  const items = snapshots.status === "ready" ? snapshots.value : emptySnapshots;
  const id = items.find(item => item.snapshotId === selection)?.snapshotId ?? items[0]?.snapshotId ?? "";
  if (denied) return <Notice tone="error">{closed}</Notice>;
  return <div className="ledger-backup">
    <p className="ledger-backup-intro">Рабочая база хранится локально. В приватный Git отправляются только зашифрованные копии.</p>
    <BackupCards key={JSON.stringify([
      id, snapshots.status, target.state, target.state === "empty" ? target.id : null,
      status.state === "failed" ? [status.snapshotId, status.code] : null,
      git.state === "failed" ? git.snapshotId : null,
    ])} {...props} items={items} id={id} busy={busy} run={run} restoredTo={restoredTo} onRestored={setRestoredTo}
      select={next => { if (next !== id) select(next); }} />
  </div>;
}

function BackupCards({
  items, id, select, busy, run, restoredTo, onRestored, primary = true,
  snapshots, status, git, target, save, retry, sync, preview, restore, openRestored,
}: AllowedProps & {
  items: readonly BackupSnapshot[];
  id: string;
  select(id: string): void;
  restoredTo: string | null;
  onRestored(targetId: string): void;
  busy: boolean;
  run: Run;
  primary?: boolean;
}) {
  const [checked, setChecked] = useState<BackupPreview | null>(null);
  const [dialog, setDialog] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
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
    if (busy || !dialog || !confirmed || checked?.snapshotId !== id || target.state !== "empty" || restored) return;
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
  const latest = items[0];
  const selected = items.find(item => item.snapshotId === id);

  return <div>
    {error && <Notice tone="error">{error}</Notice>}
    <div className="ledger-backup-grid">
      <section className="ledger-backup-card" aria-label="Снимки и синхронизация">
        <div className="ledger-backup-head">
          <h2>Зашифрованные копии</h2>
          <Button rank={primary ? "primary" : "secondary"} disabled={busy || saving}
            onClick={() => void perform(retryable ? retry : save, "Не удалось сохранить зашифрованную копию.")}>
            {retryable ? "Повторить сохранение" : "Создать зашифрованную копию"}</Button>
        </div>
        <Metrics label="Последняя копия" items={[
          { id: "latest", label: "Последняя копия", value: latest ? formatDate(latest.capturedAt) : "Нет копий" },
          { id: "state", label: "Сохранение", value: saving ? "Выполняется" : status.state === "failed" ? "Ошибка" : status.state === "saved" ? "Сохранена" : "—",
            tone: status.state === "failed" ? "error" : status.state === "saved" ? "success" : undefined },
          { id: "git", label: "Git", value: git.state === "unavailable" ? "Не настроен" : git.state === "synced" ? "Синхронизирован"
            : git.state === "failed" ? "Ошибка" : "Готов", tone: git.state === "failed" ? "error" : git.state === "synced" ? "success" : undefined },
        ]} />
        {saving && <p role="status">Сохранение зашифрованной копии…</p>}
        {status.state === "saved" && <p role="status">Зашифрованная копия сохранена локально.</p>}
        {status.state === "saved" && status.notes?.map(note => <Notice key={note} tone="warning">{note}</Notice>)}
        {status.state === "failed" && <Notice tone="error">{saveErrors[status.code]}</Notice>}
        {snapshots.status === "loading" && <p role="status">Загрузка списка снимков…</p>}
        {snapshots.status === "error" && <Notice tone="error">Не удалось загрузить список снимков.</Notice>}
        {snapshots.status === "ready" && (items.length ? <DataTable label="Снимки" columns={[
          { key: "date", label: "Дата" }, { key: "id", label: "Снимок" }, { key: "state", label: "Состояние" },
          { key: "action", label: "Действия", align: "end" },
        ]} groups={[{ id: "snapshots", rows: items.map(item => ({ id: item.snapshotId, cells: {
          date: formatDate(item.capturedAt), id: item.snapshotId,
          state: <span className="ledger-badge" data-tone={git.state === "synced" && git.snapshotId === item.snapshotId ? "success" : undefined}>
            {git.state === "synced" && git.snapshotId === item.snapshotId ? "Зашифрована · в Git" : "Зашифрована"}</span>,
          action: item.snapshotId === id ? <strong>Выбрана</strong>
            : <Button rank="quiet" disabled={busy} aria-label={`Выбрать копию ${item.snapshotId}`} onClick={() => select(item.snapshotId)}>Выбрать</Button>,
        } })) }]} /> : <EmptyState>Снимков пока нет.</EmptyState>)}
        {selected && <p className="ledger-backup-selected">Выбрана копия {formatDate(selected.capturedAt)} · {selected.snapshotId}</p>}
        <div className="ledger-backup-actions">
          <Button rank="secondary" disabled={busy || !id} onClick={verify}>Проверить копию</Button>
          <Button rank="secondary" disabled={busy || !canSync || synced}
            onClick={() => void perform(() => sync(id), "Не удалось синхронизировать снимок с Git.")}>Синхронизировать с Git</Button>
        </div>
        <p role="status">{gitStatus(git, id, canSync)}</p>
        {checked && <div className="ledger-backup-row" role="status">
          <strong>Проверка пройдена.</strong>
          <p>{formatDate(checked.capturedAt)} · {bytes.format(checked.bytes)} · Записей: {number.format(Object.values(checked.counts).reduce((total, count) => total + count, 0))}</p>
        </div>}
      </section>
      <section className="ledger-backup-card ledger-backup-danger" aria-label="Безопасное восстановление">
        <h2>Безопасное восстановление</h2>
        <Notice tone="warning">Восстановление пишет проверенную копию в отдельный пустой профиль. Рабочая база останется доступной.</Notice>
        {target.state === "occupied" && <p>Целевой профиль содержит данные. Выберите отдельный пустой профиль.</p>}
        {target.state === "unavailable" && <p>Для восстановления нужен отдельный пустой профиль.</p>}
        {target.state === "empty" && <p>Целевой профиль: <strong>{target.label}</strong></p>}
        {restoredTo && <p role="status">Копия восстановлена в отдельный профиль.</p>}
        <div className="ledger-backup-actions">
          {restoredTo && <Button rank="secondary" disabled={busy}
            onClick={() => void perform(() => openRestored(restoredTo), "Не удалось открыть восстановленную копию.")}>Открыть восстановленную копию</Button>}
          <Button rank="secondary" disabled={!canRestore} onClick={() => { setConfirmed(false); setDialog(true); }}>Подготовить восстановление</Button>
        </div>
        {dialog && target.state === "empty" && <ConfirmDialog title="Подтвердите восстановление" confirm="Восстановить в отдельный профиль"
          danger busy={busy} canConfirm={confirmed} onCancel={() => setDialog(false)} onConfirm={restoreConfirmed}>
          <p>Целевой профиль: <strong>{target.label}</strong></p>
          <label className="ledger-backup-confirm">
            <input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.currentTarget.checked)} />
            Подтверждаю восстановление в отдельный пустой профиль
          </label>
        </ConfirmDialog>}
      </section>
    </div>
  </div>;
}
