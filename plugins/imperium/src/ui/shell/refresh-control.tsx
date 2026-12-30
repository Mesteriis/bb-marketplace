// D1113: кнопка «Обновить» у заголовка центра и перечитывание при возвращении на вкладку.
import { useEffect, useSyncExternalStore } from "react";
import type { Refresh } from "../state/refresh.ts";
import { shellT, type ShellTranslator } from "./i18n.ts";

const RETURN_EVERY_MS = 5_000;

// Свой стиль: кнопка стоит в заголовке оболочки, а цвета берёт из темы BB.
const STYLE = `
/* На узком центре блок кнопки уходит на свою строку, а не сжимает подсказку заголовка. */
[data-part="heading"]:has(> [data-part="refresh"]) { flex-wrap: wrap; row-gap: 4px; }
[data-part="refresh"] { display: inline-flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 4px 8px; margin-left: auto; min-width: 0; color: var(--muted-foreground); font-size: 14px; }
[data-part="refresh"] button { flex: none; min-height: 28px; padding: 2px 8px; border: 1px solid var(--border); border-radius: 4px; background: transparent; color: var(--foreground); font: inherit; cursor: pointer; }
[data-part="refresh"] button[aria-disabled="true"] { opacity: 0.5; cursor: default; }
`;

export function RefreshControl({ refresh, t = shellT }: { readonly refresh: Refresh; readonly t?: ShellTranslator }) {
  const state = useSyncExternalStore(refresh.subscribe, refresh.state, refresh.state);
  const reading = state === "reading";
  return (
    <span data-part="refresh">
      <style>{STYLE}</style>
      <span role="status">{state === "idle" ? "" : t(reading ? "shell.refresh.busy" : "shell.refresh.failed")}</span>
      <button type="button" aria-disabled={reading} onClick={refresh.now}>{t(state === "failed" ? "common.retry" : "shell.refresh")}</button>
    </span>
  );
}

/** Возвращение на вкладку (`visibilitychange`, `focus`) — не чаще раза в 5 секунд. */
export function useReturnRefresh(refresh: Refresh | undefined): void {
  useEffect(() => {
    if (refresh === undefined) return;
    // Открытие вкладки само читает всё: отсчёт идёт от него.
    let last = Date.now();
    const back = (): void => {
      const since = Date.now() - last;
      // Отрицательный срок — часы перевели назад: ждать, пока они догонят, незачем.
      if (document.visibilityState === "hidden" || (since >= 0 && since < RETURN_EVERY_MS)) return;
      last = Date.now();
      refresh.now();
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, [refresh]);
}
