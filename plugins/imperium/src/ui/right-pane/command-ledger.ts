// Команды очереди (P4-06, ревью T1465): что в пути, что уже отвечено и чем кончилось. Живёт над вкладками — по порту,
// а не в компоненте: уход на другую вкладку и обратно или новое монтирование не открывают отправленную запись заново.
// Ключ записи несёт её ревизию: ответ и выбор относятся к той формулировке, которую видел владелец.
import type { AttentionItem, CommandReply, RightPanePort } from "./ports.ts";
import { messageOf } from "./tab-frame.tsx";

export const recordKey = (item: AttentionItem): string => JSON.stringify([item.id, item.rev, item.reconcile?.openedSeq ?? null]);

/** The reply of the port is data from outside: anything but the two shapes of the contract is a refusal. */
const isReply = (value: unknown): value is CommandReply => {
  if (typeof value !== "object" || value === null) return false;
  const { ok, code } = value as { ok?: unknown; code?: unknown };
  return ok === true || (ok === false && typeof code === "string");
};

export type Refusal = { readonly code: string } | { readonly badReply: true };

export interface LedgerState {
  readonly busy: ReadonlySet<string>;
  /** Record key → the stamp of its accepted answer; a queue read before that stamp does not show the record's fate. */
  readonly closed: ReadonlyMap<string, number>;
  readonly errors: ReadonlyMap<string, Refusal>;
  /** Commands the port has accepted (or found closed): each asks for a new read. */
  readonly answered: number;
  readonly notice: "saved" | "closed" | null;
}

export interface CommandLedger {
  readonly state: () => LedgerState;
  readonly subscribe: (listener: () => void) => () => void;
  /** A moment of this ledger's own clock; a read takes one before asking. */
  readonly stamp: () => number;
  /** Sends at most one command per record key while it is in flight. */
  readonly send: (key: string, run: () => Promise<CommandReply>) => void;
}

const EMPTY: LedgerState = { busy: new Set(), closed: new Map(), errors: new Map(), answered: 0, notice: null };

function createLedger(): CommandLedger {
  let state = EMPTY;
  let clock = 0;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<LedgerState>): void => {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  };
  const busyWithout = (key: string) => new Set([...state.busy].filter((other) => other !== key));
  const errorsWithout = (key: string) => new Map([...state.errors].filter(([other]) => other !== key));
  const refused = (key: string, refusal: Refusal): void => set({ busy: busyWithout(key), errors: new Map(errorsWithout(key)).set(key, refusal) });
  const settled = (key: string, reply: unknown): void => {
    if (!isReply(reply)) return refused(key, { badReply: true });
    if (!reply.ok && reply.code !== "reconcile_closed") return refused(key, { code: reply.code });
    set({
      busy: busyWithout(key),
      closed: new Map(state.closed).set(key, ++clock),
      answered: state.answered + 1,
      notice: reply.ok ? "saved" : "closed",
    });
  };
  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    stamp: () => ++clock,
    send(key, run) {
      if (state.busy.has(key)) return;
      set({ busy: new Set(state.busy).add(key), errors: errorsWithout(key), notice: null });
      // Called at once; a throw of the port is a refusal like a rejected promise.
      new Promise<unknown>((resolve) => resolve(run())).then(
        (reply) => settled(key, reply),
        (error: unknown) => refused(key, { code: messageOf(error) }),
      );
    },
  };
}

const ledgers = new WeakMap<RightPanePort, CommandLedger>();
/** With no port there is nothing to send. */
const NONE = createLedger();

export function ledgerOf(port: RightPanePort | undefined): CommandLedger {
  if (port === undefined) return NONE;
  let ledger = ledgers.get(port);
  if (ledger === undefined) ledgers.set(port, (ledger = createLedger()));
  return ledger;
}
