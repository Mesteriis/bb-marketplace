import type { ReactNode } from "react";
import type { z } from "zod";
import { activityRow, monthCheck } from "../../../core/workspace/activity.ts";
import type { OverviewData } from "../../../ui/overview-import/index.ts";
import { card } from "../../../ui/expense-reconciliation/controls.ts";
import { backupRpcContract } from "../backup-host/contract.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

type Access = Pick<LedgerScreenProps, "call" | "session">;
type CheckSelection = { month?: string; contractId?: string };
type Events = z.output<typeof activityRow>[];

function useChecks({ call, session, month, contractId }: Access & CheckSelection) {
  return useFinanceData(async () => month && contractId && session.scopes.includes("archive")
    ? monthCheck.array().parse(await call("workspace.monthChecks", { month, contractId })) : []);
}

function useActivity({ call, session }: Access, enabled = true) {
  return useFinanceData(async () => {
    if (!enabled) return { events: [], backupError: "" };
    const events = session.scopes.includes("archive")
      ? activityRow.array().parse(await call("workspace.activity", {})) : [];
    let backupError = "";
    if (session.scopes.includes("git-backup")) {
      try {
        events.push(...backupRpcContract["backup.activity"].output.parse(await call("backup.activity", {})));
        const snapshots = backupRpcContract["backup.list"].output.parse(await call("backup.list", {}));
        events.push(...snapshots.map(row => ({ id: row.snapshotId, title: "Создана зашифрованная копия",
          at: row.capturedAt, detail: row.snapshotId })));
      } catch {
        backupError = "История резервных копий недоступна.";
      }
    }
    events.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? "") || a.id.localeCompare(b.id));
    return { events, backupError };
  });
}

function eventDetail(event: Events[number]) {
  return [event.at?.slice(0, 10), event.detail].filter(Boolean).join(" · ");
}

export function WorkspaceSummary(props: Access & CheckSelection & {
  showHistory: boolean; children: (data: Pick<OverviewData, "tasks" | "history">) => ReactNode;
}) {
  const checks = useChecks(props).data;
  const activity = useActivity(props, props.showHistory).data;
  if (checks.status === "loading" || activity.status === "loading") return <p role="status">Загрузка обзора…</p>;
  if (checks.status === "error" || activity.status === "error") return <p role="alert">Не удалось загрузить обзор Ledger.</p>;
  return <>
    {props.children({
      tasks: checks.value.map(check => ({ ...check, status: check.completed ? "Готово" : undefined })),
      history: activity.value.events.slice(0, 4).map(event => ({ ...event, detail: eventDetail(event) })),
    })}
  </>;
}

export function MonthChecks(props: Access & Pick<LedgerScreenProps, "navigate"> & {
  month: string; contractId: string; children: (ready: boolean) => ReactNode;
}) {
  const { data } = useChecks(props);
  const open = data.status === "ready" ? data.value.filter(check => !check.completed) : [];
  const ready = data.status === "ready" && data.value.length > 0 && open.length === 0;
  const checklist = card("Проверки перед закрытием",
    data.status === "loading" && <p role="status">Загрузка проверок месяца…</p>,
    data.status === "error" && <p role="alert">{data.message}</p>,
    data.status === "ready" && (open.length ? <ul>{open.map(check => <li className="ledger-record-row" key={check.id}>
      <div><strong>{check.title}</strong><small>{check.detail}</small></div>
      <button type="button" onClick={() => props.navigate(check.id)} aria-label={`Открыть задачу «${check.title}»`}>Открыть</button>
    </li>)}</ul> : <p>{data.value.length ? "Все проверки пройдены." : "Проверки недоступны."}</p>));
  return <>{checklist}{props.children(ready)}</>;
}

export function ActivityHistory(props: Access) {
  const { data } = useActivity(props);
  return card("События",
    data.status === "loading" && <p role="status">Загрузка истории…</p>,
    data.status === "error" && <p role="alert">{data.message}</p>,
    data.status === "ready" && <>
      {data.value.events.length ? <ul>{data.value.events.map(event => <li className="ledger-record-row" key={event.id}>
        <strong>{event.title}</strong><span>{eventDetail(event)}</span>
      </li>)}</ul> : <p>Пока нет событий.</p>}
      {data.value.backupError && <p role="status">{data.value.backupError}</p>}
    </>);
}
