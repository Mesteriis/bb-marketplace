import type { JiraNotice } from "./types.ts";

/** One line per client and Jira instance; the month-close wording names what blocks the calculation. */
export function jiraNoticeText({ clientName, instance, kind, reason }: JiraNotice, place: "time" | "close" = "time") {
  if (kind === "unchecked") {
    return `${clientName}: подключение Jira ${instance} не проверено. Расчёт месяца обратится к Jira и остановится, если подключение не работает.`;
  }
  if (kind === "failing") {
    return place === "close"
      ? `${clientName}: Jira не работает (${instance}): ${reason}. Расчёт и закрытие месяца недоступны, пока подключение не заработает или не будет отключено.`
      : `${clientName}: Jira не отвечает (${instance}): ${reason}. Данные могут быть неполными.`;
  }
  const detail = reason === "Jira не подключена" ? "нет подключения" : reason;
  return `${clientName}: Jira не подключена (${instance}: ${detail}). Списания, внесённые только в Jira, в расчёт не попадут.`
    + (place === "time" ? " Настройте подключение в карточке клиента на экране «Клиенты»." : "");
}
