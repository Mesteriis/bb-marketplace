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
      {busy && <p role="status">Копирование…</p>}
      {error && <Notice tone="error">{error}</Notice>}
      {records.length ? <DataTable label="Копии в GitHub" columns={[
        { key: "date", label: "Дата" }, { key: "state", label: "Состояние" }, { key: "commit", label: "Коммит", align: "end" },
      ]} groups={[{ id: "records", rows: records.map(row => ({ id: row.id, cells: {
        date: <time dateTime={row.startedAt}>{date.format(new Date(row.startedAt))}</time>,
        state: <>
          <span className="ledger-badge" data-tone={row.status === "uploaded" ? "success" : row.status === "running" ? "warning" : "error"}>{statuses[row.status]}</span>
          {row.reason && <small className="ledger-backup-reason"> — {reasonText(row.reason)}</small>}
        </>,
        commit: row.status === "uploaded" && row.commit
          ? <a href={`https://github.com/Mesteriis/ledger-backups/commit/${row.commit}`}>Открыть коммит {row.commit.slice(0, 7)}</a> : "—",
      } })) }]} /> : <EmptyState>Автоматических копий пока нет.</EmptyState>}
    </div>
  </section>;
}
