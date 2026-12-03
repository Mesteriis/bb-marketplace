import { z } from "zod";
import { journalEntry } from "../../../core/registry/model.ts";
import { activityRow } from "../../../core/workspace/activity.ts";
import { Disclosure } from "../../../ui/disclosure/index.ts";
import { History } from "../../../ui/history/index.tsx";
import { historyItems, type ActivityItem } from "../../../ui/history/model.ts";
import { backupRpcContract } from "../backup-host/contract.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

const page = z.object({ items: journalEntry.array(), next: z.int().positive().nullable() });
/** The journal comes oldest first in pages; the feed needs its newest entries, so it reads up to this many. */
const journalLimit = 1000;

/** Loads «История»: workspace events, the backup history and the registry journal, each as the session may see. */
export function ConnectedHistory({ call, session, navigate, timeZone, importJournal }:
  Pick<LedgerScreenProps, "call" | "session" | "navigate"> & { timeZone: string; importJournal?: React.ReactNode }) {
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
    const journal: z.output<typeof journalEntry>[] = [];
    if (session.scopes.includes("registry")) {
      let after: number | undefined;
      do {
        const result = page.parse(await call("registry.journal", { after, limit: 100 }));
        journal.push(...result.items);
        after = result.next ?? undefined;
      } while (after !== undefined && journal.length < journalLimit);
      if (after !== undefined) problems.push(`Показаны первые ${journalLimit} записей журнала реестра.`);
    }
    return { items: historyItems({ activity, journal, timeZone }), problems };
  });
  const items = data.status === "ready" ? { status: "ready" as const, value: data.value.items } : data;
  return <History items={items} problems={data.status === "ready" ? data.value.problems : []}
    navigate={target => navigate(target === "history" ? "history" : target)}>
    {importJournal && <Disclosure label="Журнал переноса MacTower">{importJournal}</Disclosure>}
  </History>;
}
