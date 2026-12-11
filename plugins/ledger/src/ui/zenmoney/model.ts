// Words of the ZenMoney screen: account types, decision kinds, the connection state.
import type { ZenmoneyView } from "../../core/zenmoney/contract.ts";

export const accountTypes: Record<string, string> = {
  ccard: "Карта", checking: "Счёт", cash: "Наличные", debt: "Долги", loan: "Кредит", deposit: "Вклад", emoney: "Электронный кошелёк",
};
export const decisionKinds: Record<ZenmoneyView["decisions"][number]["kind"], string> = {
  duplicate: "Возможный дубль выписки", changed: "Изменена в ZenMoney", deleted: "Удалена в ZenMoney",
  problem: "Не перенесена", missing: "В выписке нет", outside: "Чей это счёт",
};

export function connectionState(status: ZenmoneyView["status"]): { text: string; tone?: "success" | "warning" | "error"; note?: string } {
  if (status.needsReconnect) return { text: status.method === "token" ? "Нужен новый токен" : "Нужно переподключить", tone: "error" };
  // The way goes under the value: a long value runs into the label on a narrow screen.
  if (status.connected) {
    const note = status.method === "token" ? "Готовый токен" : status.method === "oauth" ? "Приложение ZenMoney" : undefined;
    return { text: "Подключено", tone: "success", ...note ? { note } : {} };
  }
  if (status.configured) return { text: "Ключи сохранены, не подключено", tone: "warning" };
  return { text: "Не настроено" };
}

/** «03.12.2026, 14:05» in the owner's local time. */
export function syncedAt(value: string | null) {
  if (!value) return "Ещё не было";
  const date = new Date(value);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()}, ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The sync's answer as the screen says it. */
export type SyncCounts = {
  created: number; linked: number; updated: number; deleted: number; decisions: number; problems: number; hold: number;
  /** A sync's answer: transfers it confirmed by itself (small slice 16). */
  transfers?: number;
  /** A sync's answer: the ZenMoney accounts it made Ledger accounts of (the owner's word of 11.12.2026). */
  accounts?: readonly string[];
};
export function syncSummary(counts: SyncCounts) {
  const parts = [`новых операций ${counts.created}`, `связано с выпиской ${counts.linked}`, `обновлено ${counts.updated}`,
    `удалено ${counts.deleted}`];
  if (counts.decisions) parts.push(`требует решения ${counts.decisions}`);
  if (counts.problems) parts.push(`не перенесено ${counts.problems}`);
  if (counts.hold) parts.push(`ожидают подтверждения ${counts.hold}`);
  if (counts.transfers) parts.push(`подтверждено переводов ${counts.transfers}`);
  const made = (counts.accounts ?? []).map(title => ` Создан счёт из ZenMoney: ${title}.`).join("");
  return `Готово: ${parts.join(", ")}.${made}`;
}
