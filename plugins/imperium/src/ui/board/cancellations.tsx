// T1552: отмены в пути и их исходы — по порту действий, а не в компоненте: уход со вкладки не теряет и не повторяет их.
import { useSyncExternalStore } from "react";
import type { BoardActionsPort, CancelAnswer } from "../ports.ts";
import { refusalReason } from "../refusal-text.ts";
import type { BoardTranslator } from "./card.tsx";

/** An answer other than success, as the board keeps it. */
type Failed =
  | { readonly kind: "notStopped" | "unconfirmed" | "notSent" }
  | Extract<CancelAnswer, { readonly kind: "refused" }>;

/** `stopping` — ждём, пока BB остановит исполнителя. */
export type Cancelling = "running" | "stopping" | Failed;

export const inProgress = (answer: Cancelling | undefined): answer is "running" | "stopping" =>
  answer === "running" || answer === "stopping";

interface Cancellations {
  readonly state: () => ReadonlyMap<string, Cancelling>;
  readonly subscribe: (listener: () => void) => () => void;
  readonly start: (taskId: string) => void;
  readonly close: (taskId: string) => void;
}

/** Any port that can cancel: the board's actions and the steps of a task. */
type Canceller = Pick<BoardActionsPort, "cancel">;

function createCancellations(port: Canceller | undefined): Cancellations {
  let state: ReadonlyMap<string, Cancelling> = new Map();
  const listeners = new Set<() => void>();
  const set = (taskId: string, next: Cancelling | undefined) => {
    const copy = new Map(state);
    if (next === undefined) copy.delete(taskId);
    else copy.set(taskId, next);
    state = copy;
    for (const listener of [...listeners]) listener();
  };
  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    start(taskId) {
      const cancel = port?.cancel;
      if (cancel === undefined || inProgress(state.get(taskId))) return;
      set(taskId, "running");
      new Promise<CancelAnswer>((resolve) => resolve(cancel(taskId, () => set(taskId, "stopping")))).then(
        (answer) => set(taskId, answer.kind === "cancelled" ? undefined : (answer as Failed)),
        () => set(taskId, { kind: "unconfirmed" }),
      );
    },
    close: (taskId) => set(taskId, undefined),
  };
}

const kept = new WeakMap<Canceller, Cancellations>();
const NONE = createCancellations(undefined);

export function useCancellations(port: Canceller | undefined) {
  let store = port === undefined ? NONE : kept.get(port);
  if (store === undefined) kept.set(port!, (store = createCancellations(port)));
  const state = useSyncExternalStore(store.subscribe, store.state);
  return { state, start: store.start, close: store.close };
}

const said = (t: BoardTranslator, answer: Failed): string => {
  if (answer.kind === "refused") return t("board.cancel.refused", { reason: refusalReason(t, answer.error, t("board.refused.unknown")) });
  return t(`board.cancel.${answer.kind}`);
};

export function CancelNotices({ t, state, onClose }: {
  readonly t: BoardTranslator;
  readonly state: ReadonlyMap<string, Cancelling>;
  readonly onClose: (taskId: string) => void;
}) {
  return [...state].map(([taskId, answer]) => (
    <div key={taskId} data-part="notice" role={inProgress(answer) ? "status" : "alert"}>
      <p><b>{t("board.notice.task", { id: taskId })}</b></p>
      <p>{inProgress(answer) ? t(`board.cancel.${answer}`) : said(t, answer)}</p>
      {inProgress(answer) ? null : <button type="button" aria-label={t("board.notice.close", { id: taskId })} onClick={() => onClose(taskId)}>{t("common.close")}</button>}
    </div>
  ));
}
