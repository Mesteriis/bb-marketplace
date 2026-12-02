import { useState } from "react";
import type { z } from "zod";
import { githubBackupContract, type githubBackupRecord } from "../github-backup/contract.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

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

  return <section className="ledger-backup" aria-labelledby="ledger-github-backup-title">
    <div className="ledger-backup-card">
      <h2 id="ledger-github-backup-title">История резервных копий GitHub</h2>
      <p>Каждый день в 03:00 по времени сервера · Mesteriis/ledger-backups</p>
      <div className="ledger-backup-actions">
        <button type="button" className="ledger-backup-primary"
          disabled={busy || records[0]?.status === "running"} onClick={() => void run()}>Создать копию сейчас</button>
        <button type="button" onClick={() => void refresh()}>Обновить историю</button>
      </div>
      {busy && <p role="status">Копирование…</p>}
      {error && <p role="alert">{error}</p>}
      {records.length ? <ol>{records.map(row => <li className="ledger-backup-row" key={row.id}>
        <time dateTime={row.startedAt}>{date.format(new Date(row.startedAt))}</time>
        <p>{statuses[row.status]}</p>
        {row.status === "uploaded" && row.commit && <a href={`https://github.com/Mesteriis/ledger-backups/commit/${row.commit}`}>
          Открыть коммит {row.commit.slice(0, 7)}
        </a>}
      </li>)}</ol> : <p>Автоматических копий пока нет.</p>}
    </div>
  </section>;
}
