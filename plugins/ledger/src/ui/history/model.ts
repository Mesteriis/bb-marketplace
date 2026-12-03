import type { JournalEntry } from "../../core/registry/model.ts";
import { formatDay } from "../kit/dates.ts";

/** A workspace event as `workspace.activity` or the backup history gives it; `source` marks backup rows. */
export type ActivityItem = { id: string; title: string; detail: string; at: string | null; source?: "backup" };
export type HistoryTarget = "clients" | "contracts" | "close" | "invoices" | "time" | "expenses" | "bank" | "quarter" | "archive" | "tax" | "backup" | "history";

export interface HistoryItem {
  id: string;
  at: string | null;
  day: string;
  time: string;
  text: string;
  section: string;
  object?: { label: string; target: HistoryTarget };
}

const activityKinds: Record<string, { section: string; label: string; target: HistoryTarget }> = {
  import: { section: "Перенос MacTower", label: "Журнал переноса", target: "history" },
  close: { section: "Закрытие месяца", label: "Закрытие месяца", target: "close" },
  invoice: { section: "Счета", label: "Счета", target: "invoices" },
  meeting: { section: "Время и встречи", label: "Время и встречи", target: "time" },
  expense: { section: "Расходы", label: "Расходы и компенсации", target: "expenses" },
  bank: { section: "Банковская сверка", label: "Банковская сверка", target: "bank" },
  quarter: { section: "Квартальный пакет", label: "Квартальный пакет", target: "quarter" },
  archive: { section: "Архив AEAT", label: "Архив AEAT", target: "archive" },
  gestor: { section: "Налоги", label: "Налоговое планирование", target: "tax" },
  tax: { section: "Налоги", label: "Налоговое планирование", target: "tax" },
};
const backupKind = { section: "Резервные копии", label: "Резервные копии", target: "backup" as const };

const journalTexts: Record<string, { add: string; update: string }> = {
  business: { add: "Добавлен предприниматель", update: "Изменён предприниматель" },
  client: { add: "Добавлен клиент", update: "Изменён клиент" },
  project: { add: "Добавлен проект", update: "Изменён проект" },
  contract: { add: "Добавлен договор", update: "Изменён договор" },
  personalIncome: { add: "Добавлен личный доход", update: "Изменён личный доход" },
  contractVersion: { add: "Добавлена версия договора", update: "Изменена версия договора" },
  rate: { add: "Добавлена ставка", update: "Изменена ставка" },
  signedFile: { add: "Добавлен подписанный файл", update: "Изменён подписанный файл" },
  settlement: { add: "Изменены расчёты договора", update: "Изменены расчёты договора" },
  employmentDocument: { add: "Добавлен документ по трудовому договору", update: "Изменён документ по трудовому договору" },
  jiraConnection: { add: "Добавлено подключение Jira", update: "Изменено подключение Jira" },
};
const journalTargets: Record<string, HistoryTarget> = {
  business: "clients", client: "clients", project: "clients", jiraConnection: "clients", employmentDocument: "clients",
  contract: "contracts", contractVersion: "contracts", rate: "contracts", signedFile: "contracts", settlement: "contracts",
  personalIncome: "tax",
};

function journalText(entry: Pick<JournalEntry, "kind" | "action">) {
  if (entry.action === "closeRate") return "Завершена ставка";
  if (entry.action === "setSettlement") return "Изменены расчёты договора";
  const texts = journalTexts[entry.kind];
  return texts ? texts[entry.action === "add" ? "add" : "update"] : "Изменение реестра";
}

function objectLabel(entry: Pick<JournalEntry, "recordId" | "after">) {
  const after = entry.after as Record<string, unknown>;
  for (const key of ["name", "reference", "title"]) if (typeof after[key] === "string" && after[key]) return String(after[key]);
  if (typeof after.version === "number") return `Версия ${after.version}`;
  return entry.recordId;
}

/** `02.12.2026` and `10:05` in the given zone; a bare day has no time. */
function when(at: string | null, timeZone: string) {
  if (!at) return { day: "Без даты", time: "—" };
  if (/^\d{4}-\d{2}-\d{2}$/.test(at)) return { day: formatDay(at), time: "—" };
  const date = new Date(at);
  const parts = new Intl.DateTimeFormat("ru-RU", { timeZone, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(date);
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "";
  return { day: `${part("day")}.${part("month")}.${part("year")}`, time: `${part("hour")}:${part("minute")}` };
}

/** One feed, newest first: workspace events and registry changes as people say them, each with its section and object. */
export function historyItems({ activity, journal, timeZone }: {
  activity: readonly ActivityItem[]; journal: readonly Pick<JournalEntry, "sequence" | "at" | "kind" | "recordId" | "action" | "after">[]; timeZone: string;
}): HistoryItem[] {
  const items: (HistoryItem & { order: number })[] = [];
  for (const row of activity) {
    const kind = row.source === "backup" ? backupKind : activityKinds[row.id.split(":")[0] ?? ""] ?? backupKind;
    items.push({ id: `activity:${row.id}`, at: row.at, ...when(row.at, timeZone), order: 0,
      text: row.detail ? `${row.title} · ${row.detail}` : row.title, section: kind.section,
      object: { label: kind.label, target: kind.target } });
  }
  for (const entry of journal) {
    items.push({ id: `journal:${entry.sequence}`, at: entry.at, ...when(entry.at, timeZone), order: entry.sequence,
      text: journalText(entry), section: "Реестр",
      object: { label: objectLabel(entry), target: journalTargets[entry.kind] ?? "clients" } });
  }
  // Undated events go last; equal times keep the journal's order, newest first.
  const key = (item: { at: string | null }) => item.at === null ? "" : item.at.length === 10 ? `${item.at}T00:00:00.000Z` : new Date(item.at).toISOString();
  return items.sort((a, b) => key(b).localeCompare(key(a)) || b.order - a.order).map(({ order: _, ...item }) => item);
}

/** The sections present in the feed, in the order they first appear. */
export function historySections(items: readonly HistoryItem[]) {
  return [...new Set(items.map(item => item.section))];
}
