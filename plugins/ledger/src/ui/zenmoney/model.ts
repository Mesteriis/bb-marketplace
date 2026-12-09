// Words of the ZenMoney screen: account types, decision kinds, the connection state.
import type { ZenmoneyView } from "../../core/zenmoney/contract.ts";

export const accountTypes: Record<string, string> = {
  ccard: "Карта", checking: "Счёт", cash: "Наличные", debt: "Долги", loan: "Кредит", deposit: "Вклад", emoney: "Электронный кошелёк",
};
export const decisionKinds: Record<ZenmoneyView["decisions"][number]["kind"], string> = {
  duplicate: "Возможный дубль выписки", changed: "Изменена в ZenMoney", deleted: "Удалена в ZenMoney",
  problem: "Не перенесена", missing: "В выписке нет",
};

export function connectionState(status: ZenmoneyView["status"]): { text: string; tone?: "success" | "warning" | "error" } {
  if (status.needsReconnect) return { text: status.method === "token" ? "Нужен новый токен" : "Нужно переподключить", tone: "error" };
  if (status.connected) {
    const way = status.method === "token" ? " · готовый токен" : status.method === "oauth" ? " · приложение" : "";
    return { text: `Подключено${way}`, tone: "success" };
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
