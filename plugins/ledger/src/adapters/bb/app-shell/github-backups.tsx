import { useState } from "react";
import type { z } from "zod";
import { githubBackupContract, type githubBackupRecord } from "../github-backup/contract.ts";
import { reasonText } from "../github-backup/failure.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";
import { Button } from "../../../ui/kit/button.tsx";
import { DataTable } from "../../../ui/kit/data-table.tsx";
import { EmptyState } from "../../../ui/kit/empty-state.tsx";
import { Metrics } from "../../../ui/kit/metrics.tsx";
import { Notice } from "../../../ui/kit/notice.tsx";

type Call = LedgerScreenProps["call"];
type BackupRecord = z.infer<typeof githubBackupRecord>;

const statuses: { [Status in BackupRecord["status"]]: string } = {
  running: "Выполняется",
  uploaded: "Отправлена в GitHub",
  snapshot_failed: "Ошибка создания снимка",
  upload_failed: "Ошибка отправки",
  interrupted: "Прервана",
};
const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "short" });
const repository = "https://github.com/Mesteriis/ledger-backups";
const cleanups: { [Code in NonNullable<BackupRecord["cleanup"]>["code"]]: (row: NonNullable<BackupRecord["cleanup"]>) => string } = {
  done: row => row.deleted ? `очистка: удалено старых копий — ${row.deleted}` : "",
  delete_failed: row => `очистка: удалено ${row.deleted}, не удалось удалить ${row.failed} — следующий запуск повторит`,
  list_failed: () => "очистка: список выпусков не прочитан, ничего не удалено — следующий запуск повторит",
  hash_unchecked: () => "хеш не сверён (GitHub не дал SHA-256): копия принята по размеру, старые копии не удалялись",
};
/** The clean-up of a run in words; empty — nothing to say. */
export const cleanupText = (row: BackupRecord) => row.cleanup ? cleanups[row.cleanup.code](row.cleanup) : "";

export function useGithubBackupHistory(call: Call) {
  return useFinanceData(async () =>
    githubBackupContract["backup.githubHistory"].output.parse(await call("backup.githubHistory", {})));
}

export function GithubBackupHistory({ call, records, refresh }: {
  call: Call;
  records: readonly BackupRecord[];
  refresh(): Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run() {
    setBusy(true);
    setError("");
    try {
      await call("backup.githubRun", {});
    } catch {
      setError("Не удалось запустить копирование.");
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  const latest = records[0];
  return <section className="ledger-backup" aria-labelledby="ledger-github-backup-title">
    <div className="ledger-backup-card">
      <div className="ledger-backup-head">
        <h2 id="ledger-github-backup-title">Резервные копии в GitHub</h2>
        <span className="ledger-backup-actions">
          <Button rank="quiet" onClick={() => void refresh()}>Обновить историю</Button>
          <Button rank="primary" disabled={busy || latest?.status === "running"} onClick={() => void run()}>Создать копию сейчас</Button>
        </span>
      </div>
      <Metrics label="Последняя копия в GitHub" items={[
        { id: "latest", label: "Последняя копия", value: latest ? date.format(new Date(latest.startedAt)) : "Нет копий" },
        { id: "state", label: "Состояние", value: latest ? statuses[latest.status] : "—", note: latest?.reason ? reasonText(latest.reason) : undefined,
          tone: !latest ? undefined : latest.status === "uploaded" ? "success" : latest.status === "running" ? "warning" : "error" },
        { id: "schedule", label: "Расписание", value: "Ежедневно в 03:00", note: "по времени сервера · Mesteriis/ledger-backups" },
      ]} />
      <div className="ledger-backup-retention" aria-label="Где лежат копии и что удаляется">
        <p><strong>Где лежит.</strong> Каждая копия — отдельный выпуск (Releases) приватного хранилища{" "}
          <a href={`${repository}/releases`} target="_blank" rel="noreferrer noopener">Mesteriis/ledger-backups</a> с одним файлом SQLite и тегом{" "}
          <code>ledger-auto-…</code>. Копия принята, когда размер (и хеш SHA-256, если GitHub его дал) загруженного файла совпали с локальным снимком.</p>
        <p><strong>Что хранится.</strong> Последняя копия каждого дня за последние 30 дней и последняя успешная копия каждого месяца — бессрочно.
          Дни и месяцы считаются по UTC.</p>
        <p><strong>Что удаляется.</strong> Остальные автоматические копии — выпуск вместе с тегом, только после новой копии со сверенными размером и хешем. Сбой
          загрузки ничего не удаляет. Прежние копии в истории git (<code>snapshots/automatic/</code>), ручные копии и другие выпуски
          не удаляются никогда.</p>
      </div>
      {busy && <p role="status">Копирование…</p>}
      {error && <Notice tone="error">{error}</Notice>}
      {records.length ? <DataTable label="Копии в GitHub" columns={[
        { key: "date", label: "Дата" }, { key: "state", label: "Состояние" }, { key: "place", label: "Где лежит", align: "end" },
      ]} groups={[{ id: "records", rows: records.map(row => ({ id: row.id, cells: {
        date: <time dateTime={row.startedAt}>{date.format(new Date(row.startedAt))}</time>,
        state: <>
          <span className="ledger-badge" data-tone={row.status === "uploaded" ? "success" : row.status === "running" ? "warning" : "error"}>{statuses[row.status]}</span>
          {row.reason && <small className="ledger-backup-reason"> — {reasonText(row.reason)}</small>}
          {cleanupText(row) && <small className="ledger-backup-reason" data-cleanup={row.cleanup!.code}> — {cleanupText(row)}</small>}
        </>,
        place: row.status === "uploaded" && row.release
          ? <a href={`${repository}/releases/tag/${row.release.tag}`} target="_blank" rel="noreferrer noopener">Открыть выпуск</a>
          : row.status === "uploaded" && row.commit
            ? <a href={`${repository}/commit/${row.commit}`}>Открыть коммит {row.commit.slice(0, 7)}</a> : "—",
      } })) }]} /> : <EmptyState>Автоматических копий пока нет.</EmptyState>}
    </div>
  </section>;
}
