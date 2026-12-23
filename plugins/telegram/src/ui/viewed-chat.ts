import { useContext, useEffect } from "react";
import { OpeningUnconfirmed } from "./unconfirmed-opening.ts";

export type ReportViewedChat = (view: string, chatId: string | null, topicId?: number) => void;

/** Tells the host which conversation this document shows while it is visible and focused. */
export function useViewedChat(chatId: string | null, report: ReportViewedChat | undefined, topicId?: number) {
  const unconfirmed = useContext(OpeningUnconfirmed);
  useEffect(() => {
    if (!chatId || !report || unconfirmed) return;
    const view = crypto.randomUUID();
    let shown = false;
    const update = () => {
      const next = document.visibilityState !== "hidden" && document.hasFocus();
      if (next || shown) report(view, next ? chatId : null, next ? topicId : undefined);
      shown = next;
    };
    update();
    // The host forgets a view that stops reporting, such as a closed window.
    const timer = setInterval(update, 10_000);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      document.removeEventListener("visibilitychange", update);
      if (shown) report(view, null, undefined);
    };
  }, [chatId, report, topicId, unconfirmed]);
}
