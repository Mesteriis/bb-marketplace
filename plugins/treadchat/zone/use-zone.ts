// What the banner and the panel share: the thread's views from the server, one
// copy per thread for the whole page (the way ui/useSuperseded.ts shares the
// outline), kept current by the zone's realtime events. An event carries the
// view it announces, as this thread lists it, so a change is applied as it
// is: the list is read once when the first surface appears, and again only for
// an event that names no view (another server version).
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract } from "./contract";
import { viewFor, type StoredView } from "./store";

const NONE: StoredView[] = [];

export function reportFailure(error: unknown): void {
  toast.error(error instanceof Error ? error.message : String(error));
}

type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;
export interface ZoneSnapshot {
  readonly loaded: boolean;
  readonly views: StoredView[];
}

/** A list read this many times over, each overtaken by a newer change, is taken as it is. */
const MAX_READS = 3;
const same = (a: StoredView, b: StoredView) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** One thread's views. Exported for tests. */
export class ZoneViews {
  private current: ZoneSnapshot = { loaded: false, views: NONE };
  private readonly listeners = new Set<() => void>();
  /** A change landed while the list was out: the list may predate it, so it is read again before it is applied. */
  private stale = false;
  private reading = false;
  private scheduled = false;
  private rpc: Rpc | null = null;

  constructor(readonly threadId: string) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = (): ZoneSnapshot => this.current;
  get size(): number {
    return this.listeners.size;
  }

  /** Reads the list the first time a surface with an rpc client appears. */
  attach(rpc: Rpc): void {
    this.rpc = rpc;
    if (!this.current.loaded) this.read(0);
  }

  /** Reads the list, once at a time; a change that lands meanwhile makes it read again. */
  read(attempt: number): void {
    if (this.rpc === null || this.reading) return;
    this.reading = true;
    this.stale = false;
    this.rpc.call("zone_list", { threadId: this.threadId }).then(
      ({ views }) => {
        this.reading = false;
        if (this.stale && attempt + 1 < MAX_READS) return this.read(attempt + 1);
        this.set(views);
      },
      () => {
        this.reading = false;
      },
    );
  }

  /** A realtime event: `{ threadId, viewId, view }`, `view` being the view as this thread lists it, or null when it is gone. */
  signal(payload: unknown): void {
    const event = payload as { threadId?: string; viewId?: number; view?: StoredView | null } | null;
    if (event === null || typeof event !== "object" || event.threadId !== this.threadId) return;
    // Before the first list arrives the list is what counts; it reads again if this overtook it.
    // Before the first list arrives (or after a read that failed) the list is what counts.
    if (!this.current.loaded || event.view === undefined) {
      // The banner and the panel both hear the event: one read serves them.
      this.stale = true;
      if (!this.scheduled) {
        this.scheduled = true;
        queueMicrotask(() => {
          this.scheduled = false;
          this.read(0);
        });
      }
    } else if (event.view === null) {
      if (typeof event.viewId === "number") this.remove(event.viewId);
    } else {
      this.upsert(event.view);
    }
  }

  /** A view the server just returned from a call replaces its older copy, as this thread lists it. */
  replace(view: StoredView): void {
    const existing = this.current.views.find((candidate) => candidate.id === view.id);
    if (existing === undefined) return;
    if (view.threadId === this.threadId) return this.upsert(view);
    const narrowed = viewFor(view, this.threadId);
    // Nothing of it is this thread's any more.
    if (narrowed.view.sections.length === 0) return this.remove(view.id);
    this.upsert({ ...narrowed, hiddenAt: existing.hiddenAt });
  }

  private upsert(view: StoredView): void {
    const { views } = this.current;
    const index = views.findIndex((candidate) => candidate.id === view.id);
    if (index === -1) this.set(view.threadId === this.threadId ? [view, ...views] : [...views, view]);
    else if (!same(views[index]!, view)) this.set(views.map((candidate, at) => (at === index ? view : candidate)));
  }

  private remove(viewId: number): void {
    if (this.current.views.some((candidate) => candidate.id === viewId)) this.set(this.current.views.filter((candidate) => candidate.id !== viewId));
  }

  private set(views: StoredView[]): void {
    this.stale = true;
    this.current = { loaded: true, views };
    for (const listener of [...this.listeners]) listener();
  }
}

const stores = new Map<string, ZoneViews>();
const NO_THREAD = new ZoneViews("");

function storeFor(threadId: string): ZoneViews {
  let store = stores.get(threadId);
  if (store === undefined) {
    store = new ZoneViews(threadId);
    stores.set(threadId, store);
  }
  return store;
}

/** A store lives while a surface shows it; it is dropped a moment after the last one goes. */
function release(threadId: string, store: ZoneViews): void {
  queueMicrotask(() => {
    if (store.size === 0 && stores.get(threadId) === store) stores.delete(threadId);
  });
}

/** The thread's stored views (newest first, then those linked to it), shared by every surface of the thread. */
export function useZoneViews(threadId: string | null): { views: StoredView[]; loaded: boolean; replace: (view: StoredView) => void } {
  const rpc = useRpc<typeof rpcContract>();
  const store = threadId === null ? NO_THREAD : storeFor(threadId);
  const subscribe = useCallback(
    (listener: () => void) => {
      const stop = store.subscribe(listener);
      return () => {
        stop();
        if (threadId !== null) release(threadId, store);
      };
    },
    [store, threadId],
  );
  const { loaded, views } = useSyncExternalStore(subscribe, store.snapshot, store.snapshot);
  useEffect(() => {
    if (threadId !== null) store.attach(rpc);
  }, [store, threadId, rpc]);
  const onSignal = useCallback((payload: unknown) => store.signal(payload), [store]);
  useRealtime("treadchat-zone-changed", onSignal);
  useRealtime("treadchat-zone-published", onSignal);
  const replace = useCallback((view: StoredView) => store.replace(view), [store]);
  return { views, loaded, replace };
}
