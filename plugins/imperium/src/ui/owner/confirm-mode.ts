// T1548, T1558 (D1204): что сервер спрашивает перед приёмкой. Узнаётся из каждого ответа `owner.session.context` и из
// ответов о режиме; хранится в модуле: правые вкладки BB — отдельные деревья, а кнопки шага есть и там.
import { useSyncExternalStore } from "react";

/** `unread` — ответа ещё не было или режим незнаком. */
export type ConfirmMode = "unread" | "none" | "phrase" | "touchid";

let mode: ConfirmMode = "unread";
const listeners = new Set<() => void>();
const put = (next: ConfirmMode): void => {
  if (next === mode) return;
  mode = next;
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const hearConfirm = (answer: unknown): void => {
  const said = (answer as { confirm?: unknown } | null | undefined)?.confirm;
  put(said === "none" || said === "phrase" || said === "touchid" ? said : "unread");
};
/** Для тестов: состояние до первого ответа. */
export const resetConfirm = (): void => put("unread");
export const confirmModeNow = (): ConfirmMode => mode;
export const useConfirmMode = (): ConfirmMode => useSyncExternalStore(subscribe, () => mode, () => mode);
/**
 * Ритуалов (первой настройки, сессии, подписи каждой команды) нет ни в одном названном режиме. Зовут экраны вне этого
 * каталога; их прежние ветки видны только до первого ответа сервера, которого оболочка ждёт перед чтениями.
 */
export const useConfirmFree = (): boolean => useConfirmMode() !== "unread";
/** За нажатием «Принять» встанет окно фразы — одно, своё (D1219). */
export const useConfirmPhrased = (): boolean => useConfirmMode() === "phrase";
