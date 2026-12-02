import { Notice } from "../kit/notice.tsx";
import { jiraNoticeText } from "./jira-notice.ts";
import type { JiraNotice } from "./types.ts";

/** The same Jira plate on «Время и встречи» and «Закрытие месяца»; a failing connection reads as an error. */
export function JiraNotices({ notices, place }: { notices: readonly JiraNotice[]; place: "time" | "close" }) {
  if (!notices.length) return null;
  const tone = notices.some(notice => notice.kind === "failing") ? "error" : "warning";
  return <Notice tone={tone} urgent label="Подключения Jira">
    <ul>{notices.map(notice => <li key={notice.instance}>{jiraNoticeText(notice, place)}</li>)}</ul>
  </Notice>;
}
