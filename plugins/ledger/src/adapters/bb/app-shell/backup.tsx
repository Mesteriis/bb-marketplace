import { useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { backupRpcContract } from "../backup-host/contract.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import { GithubBackupHistory, useGithubBackupHistory } from "./github-backups.tsx";
import { BackupScreen } from "../../../ui/backup/index.tsx";
import { registryRecord } from "../../../core/registry/model.ts";
import type { LedgerScreenProps } from "./index.ts";
import { Button } from "../../../ui/kit/button.tsx";
import { EmptyState } from "../../../ui/kit/empty-state.tsx";
import { Notice } from "../../../ui/kit/notice.tsx";

const restoredPage = z.object({
  label: z.string(), items: z.array(registryRecord), next: z.int().positive().nullable(),
});

export function BackupPanel(props: LedgerScreenProps) {
  return props.session.scopes.includes("git-backup") ? <ConfiguredBackup call={props.call} /> : <BackupScreen access="denied" />;
}

function ConfiguredBackup({ call }: Pick<LedgerScreenProps, "call">) {
  const history = useGithubBackupHistory(call);
  const [local, setLocal] = useState(false);
  if (history.data.status === "loading") return <BackupScreen access="checking" />;
  if (history.data.status !== "ready" || !history.data.value.enabled) return <ActiveBackup call={call} />;
  return <>
    <GithubBackupHistory call={call} records={history.data.value.records} refresh={history.refresh} />
    <details className="ledger-disclosure" onToggle={event => setLocal(event.currentTarget.open)}>
      <summary>Локальные зашифрованные копии</summary>
      <div className="ledger-disclosure-body">{local && <ActiveBackup call={call} primary={false} />}</div>
    </details>
  </>;
}

function ActiveBackup({ call, primary = true }: Pick<LedgerScreenProps, "call"> & { primary?: boolean }) {
  const [profile, showProfile] = useState<string>();
  const [notice, setNotice] = useState("");
  const { data: previousProfile, refresh: refreshProfile } = useFinanceData(async () =>
    z.object({ targetId: z.uuidv4() }).nullable().parse(await call("backup.restoredProfile", {})));
  const { data: status, refresh } = useFinanceData(async () =>
    backupRpcContract["backup.status"].output.parse(await call("backup.status", {})));
  const { data: snapshots, refresh: refreshList } = useFinanceData(async () =>
    backupRpcContract["backup.list"].output.parse(await call("backup.list", {})));
  if (profile) return <RestoredProfile key={profile} targetId={profile} call={call} leave={() => showProfile(undefined)} />;
  if (status.status === "loading") return <BackupScreen access="checking" />;
  if (status.status === "error") return <Notice tone="error">{status.message}</Notice>;
  async function mutate(method: string, input: object = {}) {
    try {
      return await call(method, input);
    } finally {
      await Promise.all([refresh(), refreshList(), refreshProfile()]);
    }
  }
  async function openRestored(targetId: string) {
    const confirmed = backupRpcContract["backup.openRestored"].output.parse(await call("backup.openRestored", { targetId }));
    if (confirmed.targetId !== targetId) throw new Error("Профиль Ledger не найден.");
    setNotice("");
    showProfile(confirmed.targetId);
  }
  return <>
    {previousProfile.status === "ready" && previousProfile.value && <Button rank="quiet" onClick={() => {
      const targetId = previousProfile.value?.targetId;
      if (targetId) void openRestored(targetId).catch(() => setNotice("Не удалось открыть отдельный профиль."));
    }}>Открыть ранее восстановленный профиль</Button>}
    {notice && <Notice tone="error">{notice}</Notice>}
    <p>Резервная копия всего профиля Ledger.</p>
    <BackupScreen access="allowed" primary={primary} {...status.value}
    snapshots={snapshots.status === "ready" ? snapshots : { status: snapshots.status }}
    save={async () => { await mutate("backup.save"); }}
    retry={async () => { await mutate("backup.retry"); }}
    sync={async snapshotId => { await mutate("backup.sync", { snapshotId }); }}
    preview={async snapshotId => backupRpcContract["backup.preview"].output.parse(await call("backup.preview", { snapshotId }))}
    restore={async (snapshotId, targetId) => { await mutate("backup.restore", { snapshotId, confirmedSnapshotId: snapshotId, targetId }); }}
    openRestored={openRestored} />
  </>;
}

function RestoredProfile({ targetId, call, leave }: Pick<LedgerScreenProps, "call"> & { targetId: string; leave(): void }) {
  const [after, setAfter] = useState<number>();
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => back.current?.focus(), []);
  return <section aria-label="Восстановленный профиль">
    <Button ref={back} rank="secondary" onClick={leave}>Вернуться в рабочий профиль</Button>
    <RestoredClients key={after} targetId={targetId} call={call} after={after} next={setAfter} />
  </section>;
}

function RestoredClients({ targetId, call, after, next }: Pick<LedgerScreenProps, "call"> & {
  targetId: string; after?: number; next(after: number): void;
}) {
  const { data } = useFinanceData(async () =>
    restoredPage.parse(await call("backup.readRestored", { targetId, after })));
  if (data.status === "loading") return <p role="status">Загрузка восстановленной копии…</p>;
  if (data.status === "error") return <Notice tone="error">{data.message}</Notice>;
  const { label, items, next: cursor } = data.value;
  const clients = items.filter(item => item.kind === "client");
  return <>
    <h2>{label}</h2>
    <p>Восстановленная копия · Только чтение</p>
    <h3>Клиенты</h3>
    {clients.length ? <ul>{clients.map(record => <li key={record.id}>{record.name}</li>)}</ul> : <EmptyState>В копии нет клиентов.</EmptyState>}
    {cursor !== null && <div><Button rank="quiet" onClick={() => next(cursor)}>Следующая страница</Button></div>}
  </>;
}
