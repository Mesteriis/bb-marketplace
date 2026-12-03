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
  /** `scope`: the client, contract and month the object belongs to, set before its section opens. */
  object?: { label: string; target: HistoryTarget; scope?: HistoryScope };
}

export interface HistoryScope { clientId?: string; contractId?: string; month?: string }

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

type Named = ReadonlyMap<string, string>;

function ownName(after: Record<string, unknown>) {
  for (const key of ["name", "reference", "title"]) if (typeof after[key] === "string" && after[key]) return String(after[key]);
  return undefined;
}

/** The object as people know it: its own name, or the project or contract it belongs to; never a bare key. */
function objectLabel(entry: Pick<JournalEntry, "kind" | "recordId" | "after">, named: Named) {
  const after = entry.after as Record<string, unknown>;
  const own = ownName(after);
  if (own) return own;
  if (typeof after.version === "number") return `Версия ${after.version}`;
  const of = (key: string) => typeof after[key] === "string" ? named.get(`${key === "projectId" ? "project" : "contract"}:${after[key]}`) : undefined;
  if (entry.kind === "rate") return of("projectId") ? `Ставка · ${of("projectId")}` : "Ставка";
  if (entry.kind === "settlement") return of("contractId") ? `Расчёты · ${of("contractId")}` : "Расчёты договора";
  return entry.recordId;
}

/** The `2026-11` month of an event in the given zone, or none for an undated one. */
function monthOf(at: string | null, timeZone: string) {
  if (!at) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(at)) return at.slice(0, 7);
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(new Date(at));
  return `${parts.find(part => part.type === "year")?.value}-${parts.find(part => part.type === "month")?.value}`;
}

/** The client and contract a journal record belongs to, from its own fields or its contract's. */
function recordScope(entry: Pick<JournalEntry, "kind" | "recordId" | "after">, contractClients: ReadonlyMap<string, string>) {
  const after = entry.after as Record<string, unknown>;
  const text = (key: string) => typeof after[key] === "string" ? String(after[key]) : undefined;
  if (entry.kind === "client") return { clientId: entry.recordId };
  if (entry.kind === "contract") return { clientId: text("clientId"), contractId: entry.recordId };
  const contractId = text("contractId");
  const clientId = text("clientId") ?? (contractId ? contractClients.get(contractId) : undefined);
  return { ...clientId ? { clientId } : {}, ...contractId ? { contractId } : {} };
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
export function historyItems({ activity, journal, timeZone, complete = true }: {
  activity: readonly ActivityItem[]; journal: readonly Pick<JournalEntry, "sequence" | "at" | "kind" | "recordId" | "action" | "after">[]; timeZone: string;
  /** False while older journal pages are unread: events older than the read part wait, so the feed stays in order. */
  complete?: boolean;
}): HistoryItem[] {
  const items: (HistoryItem & { order: number })[] = [];
  for (const row of activity) {
    const kind = row.source === "backup" ? backupKind : activityKinds[row.id.split(":")[0] ?? ""] ?? backupKind;
    items.push({ id: `activity:${row.id}`, at: row.at, ...when(row.at, timeZone), order: 0,
      text: row.detail ? `${row.title} · ${row.detail}` : row.title, section: kind.section,
      object: { label: kind.label, target: kind.target, scope: monthOf(row.at, timeZone) ? { month: monthOf(row.at, timeZone) } : {} } });
  }
  // Names of projects and contracts as the journal last saw them, for records that only point at them.
  const named = new Map<string, string>();
  const contractClients = new Map<string, string>();
  for (const entry of journal) {
    const clientId = (entry.after as Record<string, unknown>).clientId;
    if (entry.kind === "contract" && typeof clientId === "string") contractClients.set(entry.recordId, clientId);
    const name = ownName(entry.after as Record<string, unknown>);
    if (name && (entry.kind === "project" || entry.kind === "contract")) named.set(`${entry.kind}:${entry.recordId}`, name);
  }
  for (const entry of journal) {
    items.push({ id: `journal:${entry.sequence}`, at: entry.at, ...when(entry.at, timeZone), order: entry.sequence,
      text: journalText(entry), section: "Реестр",
      object: { label: objectLabel(entry, named), target: journalTargets[entry.kind] ?? "clients",
        scope: { ...recordScope(entry, contractClients), ...monthOf(entry.at, timeZone) ? { month: monthOf(entry.at, timeZone) } : {} } } });
  }
  // Undated events go last; equal times keep the journal's order, newest first.
  const key = (item: { at: string | null }) => item.at === null ? "" : item.at.length === 10 ? `${item.at}T00:00:00.000Z` : new Date(item.at).toISOString();
  const boundary = complete || !journal.length ? undefined : journal.map(key).sort()[0];
  return items.filter(item => boundary === undefined || key(item) >= boundary)
    .sort((a, b) => key(b).localeCompare(key(a)) || b.order - a.order).map(({ order: _, ...item }) => item);
}

/** The sections present in the feed, in the order they first appear. */
export function historySections(items: readonly HistoryItem[]) {
  return [...new Set(items.map(item => item.section))];
}
