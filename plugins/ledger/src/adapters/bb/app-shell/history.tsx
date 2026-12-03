import { useState } from "react";
import { z } from "zod";
import { journalEntry } from "../../../core/registry/model.ts";
import { activityRow } from "../../../core/workspace/activity.ts";
import { Disclosure } from "../../../ui/disclosure/index.ts";
import { History } from "../../../ui/history/index.tsx";
import { historyItems, type ActivityItem, type HistoryScope, type HistoryTarget } from "../../../ui/history/model.ts";
import { monthTitle } from "../../../ui/kit/dates.ts";
import { sessionRegistry } from "./context-bar.tsx";
import { backupRpcContract } from "../backup-host/contract.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

const page = z.object({ items: journalEntry.array(), next: z.int().positive().nullable() });
type Entry = z.output<typeof journalEntry>;

/** Loads «История»: workspace events, the backup history and the registry journal, each as the session may see. */
export function ConnectedHistory({ call, session, navigate, setContext, timeZone, importJournal }:
  Pick<LedgerScreenProps, "call" | "session" | "navigate" | "setContext"> & { timeZone: string; importJournal?: React.ReactNode }) {
  // An object opens its section with the record's client, contract and month, named as the registry names them.
  async function open(target: HistoryTarget, scope: HistoryScope = {}) {
    if (target !== "history" && (scope.clientId || scope.month)) {
      const registry = scope.clientId && session.scopes.includes("registry") ? await sessionRegistry(session, call).catch(() => undefined) : undefined;
      const client = registry?.clients.find(row => row.kind === "client" && row.id === scope.clientId);
      const contract = registry?.contracts.find(row => row.kind === "contract" && row.id === scope.contractId);
      setContext(current => ({
        ...current,
        ...client?.kind === "client" ? { client: { id: client.id, label: client.name }, project: undefined, account: undefined,
          contract: contract?.kind === "contract" ? { id: contract.id, label: contract.reference } : undefined } : {},
        ...scope.month ? { period: { id: scope.month, label: monthTitle(scope.month) } } : {},
      }));
    }
    navigate(target);
  }
  // Older journal pages read with «Показать ещё»: the cursor of the next one, or null once the journal is read through.
  const [older, setOlder] = useState<{ entries: Entry[]; next: number | null; pending: boolean; error?: string }>();
  const { data } = useFinanceData(async () => {
    const problems: string[] = [];
    const activity: ActivityItem[] = session.scopes.includes("archive")
      ? activityRow.array().parse(await call("workspace.activity", {})) : [];
    if (session.scopes.includes("git-backup")) {
      try {
        activity.push(...backupRpcContract["backup.activity"].output.parse(await call("backup.activity", {}))
          .map(row => ({ ...row, source: "backup" as const })));
        activity.push(...backupRpcContract["backup.list"].output.parse(await call("backup.list", {})).map(row => ({
          id: row.snapshotId, title: "Создана зашифрованная копия", at: row.capturedAt, detail: row.snapshotId, source: "backup" as const })));
      } catch {
        problems.push("История резервных копий недоступна.");
      }
    }
    // The journal is read from its end, newest first, a page at a time.
    const first = session.scopes.includes("registry")
      ? page.parse(await call("registry.journal", { newestFirst: true, limit: 100 })) : { items: [], next: null };
    return { activity, first, problems };
  });
  const journal = data.status === "ready" ? [...data.value.first.items, ...older?.entries ?? []] : [];
  const next = data.status === "ready" ? (older ? older.next : data.value.first.next) : null;
  async function more() {
    if (next === null || older?.pending) return;
    setOlder(current => ({ entries: current?.entries ?? [], next, pending: true }));
    try {
      const result = page.parse(await call("registry.journal", { newestFirst: true, after: next, limit: 100 }));
      setOlder(current => ({ entries: [...current?.entries ?? [], ...result.items], next: result.next, pending: false }));
    } catch {
      setOlder(current => ({ entries: current?.entries ?? [], next, pending: false, error: "Не удалось загрузить более старые записи журнала." }));
    }
  }
  const items = data.status === "ready"
    ? { status: "ready" as const, value: historyItems({ activity: data.value.activity, journal, timeZone, complete: next === null }) } : data;
  return <History items={items} problems={data.status === "ready" ? [...data.value.problems, ...older?.error ? [older.error] : []] : []}
    more={next === null ? undefined : { pending: !!older?.pending, load: () => void more() }}
    navigate={(target, scope) => void open(target, scope)}>
    {importJournal && <Disclosure label="Журнал переноса MacTower">{importJournal}</Disclosure>}
  </History>;
}
