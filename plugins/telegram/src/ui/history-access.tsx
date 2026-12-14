import { useState } from "react";
import { historyAccessPayload } from "../core/agent-read.ts";
import { useTelegramLocale } from "./i18n/index.tsx";
import { useApprovalSeconds } from "./approval-countdown.tsx";

export function HistoryAccess({ payload, expiresAt, submit, cancel }: {
  payload: unknown;
  expiresAt?: number | null;
  submit: (value: boolean) => Promise<void>;
  cancel: () => Promise<void>;
}) {
  const { locale } = useTelegramLocale();
  const ru = locale === "ru";
  const parsed = historyAccessPayload.safeParse(payload);
  const seconds = useApprovalSeconds(expiresAt);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  async function decide(allow: boolean) {
    setState("busy");
    try { await (allow ? submit(true) : cancel()); }
    catch { setState("failed"); }
  }
  return <section className="mtg-agent-approval" lang={locale} data-bb-ru-skip style={{ overflowWrap: "anywhere" }}>
    <strong>{ru ? "Разрешить ИИ читать этот чат Telegram?" : "Allow AI to read this Telegram chat?"}</strong>
    {parsed.success && <>
      <bdi>{parsed.data.name}</bdi>
      <div>{parsed.data.account && <bdi>{parsed.data.account} · </bdi>}ID {parsed.data.id}</div>
      <p>{ru ? "Все агенты BB смогут искать и читать сообщения всех участников, пока вы не отключите доступ в сведениях о чате."
        : "All BB agents can search and read messages from everyone until you revoke access in Chat details."}</p>
    </>}
    {(!parsed.success || state === "failed" || seconds === 0) && <p role="alert">{ru ? "Запрос недоступен" : "Request unavailable"}</p>}
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      <button type="button" className="mtg-action" disabled={state === "busy"} onClick={() => void decide(false)}>{ru ? "Отказать" : "Deny"}</button>
      <button type="button" className="mtg-action" data-variant="primary" disabled={!parsed.success || state !== "idle" || seconds === 0}
        onClick={() => void decide(true)}>{ru ? "Разрешить чтение" : "Allow reading"}</button>
    </div>
  </section>;
}
