// Данные и связь (P4-02, P4-02b): одна сверка на хранилище — по интервалу и по сигналу, восстановление по ревизии,
// статус области. Таймер и часы передаются снаружи; хост сюда не заходит (источник — порт).
import { useEffect, useRef } from "react";
import type { PaneStatus, RealtimeState, RevisionSource, VisibilityPort } from "../ports.ts";
import { linkReducer, LINK_TIMING, type LinkEvent, type LinkTiming } from "./connection.ts";
import type { UiStore } from "./view-state.ts";

const TICK_MS = 1_000;

export interface Scheduler {
  /** Calls `fn` every `ms`; returns the cancel function. */
  every(ms: number, fn: () => void): () => void;
}

export const browserScheduler: Scheduler = {
  every(ms, fn) {
    const timer = setInterval(fn, ms);
    return () => clearInterval(timer);
  },
};

export interface DataSyncOptions<T> {
  readonly source: RevisionSource<T>;
  /** Replaces the local data with the server's. `reconnected`: the first answer after a break. */
  readonly apply: (data: T, info: { readonly reconnected: boolean }) => void;
  readonly store: Pick<UiStore, "get" | "setConnection">;
  readonly now: () => number;
  readonly scheduler: Scheduler;
  /** Without it the tab counts as always visible. */
  readonly visibility?: VisibilityPort | undefined;
  readonly timing?: LinkTiming;
  /** Where a failed `apply` goes: the check counts as failed, and the error must still be seen. */
  readonly report?: (error: unknown) => void;
}

export interface DataSync {
  /** Starts the checks for the first user; the returned function releases this one. */
  connect(): () => void;
  /** A realtime notification: something changed, ask now. */
  signal(): void;
  realtime(state: RealtimeState): void;
}

const toConsole = (error: unknown): void => console.error(error);

/** Numbered requests: an answer is used only if no later one has answered and it has not been forgotten. */
function createRequests<T>(source: RevisionSource<T>, now: () => number, use: (data: T, started: number) => void, fail: () => void) {
  let asked = 0;
  let answered = 0;
  let again = false;
  let sent = 0;

  function answer(mine: number, take: () => void): void {
    if (mine <= answered) return;
    answered = mine;
    take();
    if (again && mine === asked) send();
  }

  function send(): void {
    const mine = ++asked;
    const started = now();
    sent = started;
    again = false;
    new Promise<T>((resolve) => resolve(source.fetch())).then(
      (data) => answer(mine, () => use(data, started)),
      () => answer(mine, fail),
    );
  }

  return {
    send,
    sentAt: (): number => sent,
    /** One request at a time; a hung one is overtaken by the next periodic check. */
    signal(): void {
      if (asked > answered) again = true;
      else send();
    },
    /** A signal waiting for the outstanding answer is not sent any more. */
    drop(): void {
      again = false;
    },
    /** Whatever is outstanding describes a time that is no longer observed. */
    forget(): void {
      answered = asked;
      again = false;
    },
  };
}

/** Takes an answer: the data first, "live" only after the data on screen was really replaced. */
function createReceiver<T>({ apply, store, now, timing = LINK_TIMING, report = toConsole }: DataSyncOptions<T>, link: (event: LinkEvent) => void) {
  let broken = false;
  return {
    /** The next accepted answer follows a break: a realtime one or a new observation. */
    interrupted(): void {
      broken = true;
    },
    accept(data: T, started: number): void {
      // An answer as old as the threshold confirms nothing: it describes the server as it was then.
      if (now() - started >= timing.lostAfterMs) return;
      const before = store.get().connection;
      try {
        // Without an earlier confirmation there is nothing to reconnect to.
        apply(data, { reconnected: before !== null && (broken || before.state === "lost") });
      } catch (error) {
        link({ type: "doubt" });
        report(error);
        return;
      }
      broken = false;
      link({ type: "confirmed", at: now() });
    },
  };
}

interface Watched {
  readonly now: () => number;
  readonly scheduler: Scheduler;
  readonly timing: LinkTiming;
  readonly link: (event: LinkEvent) => void;
  readonly requests: Pick<ReturnType<typeof createRequests>, "send" | "sentAt" | "forget" | "drop">;
  readonly interrupted: () => void;
}

/** One stretch of checking. "lost" is only ever the outcome of 45 s of its visible time without a confirmation. */
function createObservation({ now, scheduler, timing, link, requests, interrupted }: Watched) {
  let since = 0;
  let ticked = 0;
  /** null: nothing observed yet since the last start. */
  let begun: number | null = null;
  let verified = false;
  let hiddenAt = 0;
  /** Hidden time since the last confirmation or the start of the observation (D354). */
  let hidden = 0;
  let cancel: (() => void) | undefined;

  /** Nothing of before is verified: "stale" until the first answer, the threshold counts from here. */
  function begin(): void {
    since = ticked = begun = now();
    hidden = 0;
    verified = false;
    requests.forget();
    link({ type: "unobserved" });
    interrupted();
    requests.send();
  }

  function tick(): void {
    const at = now();
    // The timers stood still (sleep): what passed was not observed. An observation that never got a confirmation is
    // not restarted, or rare ticks would never let it reach "lost" (T1233).
    const stoodStill = at - ticked >= timing.refreshMs;
    ticked = at;
    if (stoodStill && verified) return begin();
    // The clock was set back: observe from now, and do not wait until it catches up with the last request.
    const setBack = at < requests.sentAt();
    if (setBack) {
      since = at;
      hidden = 0;
    }
    link({ type: "tick", now: at, since, hiddenMs: hidden, lostAfterMs: timing.lostAfterMs });
    if (setBack || at - requests.sentAt() >= timing.refreshMs) requests.send();
  }

  /** The timers run exactly while somebody can see the result. */
  function watching(): boolean {
    return cancel !== undefined;
  }

  function pause(): void {
    cancel?.();
    cancel = undefined;
    requests.drop();
    hiddenAt = now();
  }

  /** Shown after a period of checks or more — a new observation; sooner — the old one goes on. */
  function resume(): void {
    if (begun === null || now() - hiddenAt >= timing.refreshMs) begin();
    else {
      // Hidden time does not count towards "lost" and does not start the count over (D354). What fell due meanwhile
      // is asked now, or a showing shorter than a tick would never ask (T1231).
      // Not clamped: a clock moved while hidden is in this difference and in the age alike, and cancels out.
      hidden += now() - hiddenAt;
      ticked = now();
      tick();
    }
    cancel = scheduler.every(TICK_MS, tick);
  }

  return {
    watching,
    confirmed(): void {
      verified = true;
      hidden = 0;
    },
    start(visible: boolean): void {
      begun = null;
      if (visible) resume();
    },
    show(): void {
      if (!watching()) resume();
    },
    hide(): void {
      if (watching()) pause();
    },
    stop(): void {
      cancel?.();
      cancel = undefined;
      requests.forget();
      link({ type: "unobserved" });
    },
  };
}

/** A break of the realtime connection and its end; the first "connected" of all is not a reconnection. */
function followRealtime(broke: () => void, restored: () => void): (state: RealtimeState) => void {
  let down = false;
  return (state) => {
    if (state === "reconnecting") {
      down = true;
      broke();
    } else if (state === "connected" && down) {
      down = false;
      restored();
    }
  };
}

/** Starts and stops the observation, and follows the document while it runs. */
function followDocument(visibility: VisibilityPort | undefined, observation: ReturnType<typeof createObservation>) {
  let unsubscribe: (() => void) | undefined;
  const visible = (): boolean => visibility?.isVisible() ?? true;
  return {
    start(): void {
      unsubscribe = visibility?.onChange(() => (visible() ? observation.show() : observation.hide()));
      observation.start(visible());
    },
    stop(): void {
      unsubscribe?.();
      observation.stop();
    },
  };
}

export function createDataSync<T>(options: DataSyncOptions<T>): DataSync {
  const { source, store, now, scheduler, timing = LINK_TIMING, visibility } = options;
  let users = 0;
  const link = (event: LinkEvent): void => {
    if (event.type === "confirmed") observation.confirmed();
    store.setConnection(linkReducer(store.get().connection, event));
  };
  const receiver = createReceiver(options, link);
  // An answer that arrives while nothing is watched changes nothing: a hidden document is seen by nobody.
  const requests = createRequests(
    source,
    now,
    (data: T, started) => observation.watching() && receiver.accept(data, started),
    () => observation.watching() && link({ type: "doubt" }),
  );
  const observation = createObservation({ now, scheduler, timing, link, requests, interrupted: receiver.interrupted });
  const run = followDocument(visibility, observation);

  return {
    connect() {
      users += 1;
      if (users === 1) run.start();
      return () => {
        users -= 1;
        if (users === 0) run.stop();
      };
    },
    signal() {
      if (observation.watching()) requests.signal();
    },
    // A check that succeeds while a realtime break is still on returns "live": the check confirms (T1201).
    realtime: followRealtime(
      () => {
        if (users > 0) link({ type: "doubt" });
      },
      () => {
        receiver.interrupted();
        requests.forget();
        if (observation.watching()) requests.send();
      },
    ),
  };
}

const syncs = new WeakMap<UiStore, DataSync>();

/**
 * The only check that writes a store's link state (D335): the first source wins, every tree shares its users.
 * The shell creates it; screens do not call `createDataSync` themselves. They reload their data when `revision` or
 * `reconnects` changes and show their own load failures themselves (`areaStatus`).
 */
export function dataSyncOf(options: Omit<DataSyncOptions<{ readonly rev: number }>, "apply" | "store"> & { readonly store: UiStore }): DataSync {
  const found = syncs.get(options.store);
  if (found !== undefined) return found;
  const created = createDataSync({ ...options, apply: ({ rev }, { reconnected }) => options.store.setRevision(rev, reconnected) });
  syncs.set(options.store, created);
  return created;
}

/** Runs the checks while the tree is mounted and passes realtime changes on. */
export function useDataSync(sync: DataSync, realtime: RealtimeState): void {
  const current = useRef(sync);
  current.current = sync;
  useEffect(() => current.current.connect(), [sync]);
  useEffect(() => current.current.realtime(realtime), [sync, realtime]);
}

export interface AreaQuery<T> {
  /** false: nothing is wired, so nothing may be claimed about the data. */
  readonly hasSource: boolean;
  /** undefined until the first successful load. */
  readonly data: T | undefined;
  readonly error: { readonly details?: string } | undefined;
  readonly isEmpty: (data: T) => boolean;
  readonly onRetry?: () => void;
}

/** T067: `error` is only the first load; a failed refresh keeps the data with a notice over it. */
export function areaStatus<T>({ hasSource, data, error, isEmpty, onRetry }: AreaQuery<T>): PaneStatus {
  if (!hasSource) return { kind: "unconnected" };
  const failure = error === undefined ? undefined : { ...error, ...(onRetry === undefined ? {} : { onRetry }) };
  if (data === undefined) return failure === undefined ? { kind: "loading" } : { kind: "error", ...failure };
  const kind = isEmpty(data) ? "empty" : "ready";
  return failure === undefined ? { kind } : { kind, staleError: failure };
}
