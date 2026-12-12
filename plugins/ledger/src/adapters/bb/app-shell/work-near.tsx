// The neighbours of a «Работа и счета» sub-page for the wide dashboard's right column
// (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W3b): «Месяц договора», «Счета» and «Расходы и компенсации» in a
// short form, all from the month's own read (`workspace.overview`).
import { live } from "../client/live.ts";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { overviewSummary } from "../../../core/workspace/overview.ts";
import { nearExpenses, nearInvoices, nearMonth } from "../../../ui/overview/near-model.ts";
import type { NearView } from "../../../ui/shell/near.ts";
import { WatchedNearCard } from "../../../ui/shell/near-watched.ts";
import type { LedgerSection } from "../../../ui/shell/sections.ts";
import "../../../ui/shell/near.css";

type Call = (method: string, input: object) => Promise<unknown>;
type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
export type WorkNeighbour = "month" | "invoices" | "expenses";

/** The calls a page has finished, counted outside its render: the page is not drawn again when the count grows. */
export interface PageActivity {
  /** The same call, counted when it settles. */
  watch<F extends Call>(call: F): F;
  subscribe(listener: () => void): () => void;
  revision(): number;
}

/**
 * Counts the calls a page has finished. A page changes what its neighbours show (a linked payment, a saved expense),
 * so they are read again once the page's calls settle: two different numbers never stand side by side. Only what
 * stands inside `Watching` is drawn again by the count — the page itself is not, so a screen that reads whenever it is
 * drawn does not start reading in a circle (found by the scenario on «Архив AEAT», W8).
 */
export function usePageActivity(): PageActivity {
  return useMemo(() => {
    let count = 0;
    const listeners = new Set<() => void>();
    return {
      watch: <F extends Call>(call: F): F => ((method: string, input: object) => call(method, input).finally(() => {
        count++;
        for (const listener of listeners) listener();
      })) as F,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
      revision: () => count,
    };
  }, []);
}

/** What follows the page's activity: drawn with the count of its finished calls. */
export function Watching({ activity, children }: { activity: PageActivity; children(revision: number): ReactNode }) {
  return <>{children(useSyncExternalStore(activity.subscribe, activity.revision, activity.revision))}</>;
}

const titles: Record<WorkNeighbour, string> = { month: "Месяц договора", invoices: "Счета", expenses: "Расходы и компенсации" };
/** How long the page's calls must be quiet before its neighbours are read. */
const quietMs = 300;

/** A read with the key its sums were read for: the sums of the previous key stay on screen until the new ones come. */
export type QuietRead<T> = Resource<T> & { readFor?: string };
/** What the sums on screen are about: a card marks a sum that changed while this stayed the same. */
export const readFor = (data: QuietRead<unknown>) => data.status === "ready" ? data.readFor : undefined;

/**
 * A neighbour's read: started once the page's calls have been quiet for a while and again after its every burst of
 * activity; the sums on screen stay until the new ones come, so nothing blinks after every action of the page.
 * `read` is the latest one given: the read is started by `key` and `revision` only.
 */
export function useQuietRead<T>(read: () => Promise<T>, key: string, revision: number, failure: string): QuietRead<T> {
  const [data, setData] = useState<QuietRead<T>>({ status: "loading" });
  const latest = useRef(read);
  latest.current = read;
  // Background work that changed the data (`client/live.ts`) is a reason to read again as well.
  const background = useSyncExternalStore(live.subscribe, live.revision, live.revision);
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      latest.current().then(
        value => { if (current) setData({ status: "ready", value, readFor: key }); },
        () => { if (current) setData({ status: "error", message: failure }); });
    }, quietMs);
    return () => { current = false; clearTimeout(timer); };
  }, [key, revision, failure, background]);
  return data;
}

/** `render` over a neighbour's read: its card's content, or the read's own state. */
export function nearOf<T>(data: Resource<T>, render: (value: T) => NearView): Resource<NearView> {
  return data.status === "ready" ? { status: "ready", value: render(data.value) } : data;
}

/** `call` is the page's own, not the watched one: the neighbours' read does not count as the page's activity. */
export function WorkNeighbours({ call, clientId, contractId, month, revision, show, navigate }: {
  call: Call; clientId: string; contractId: string; month: string;
  /** The page's activity (`usePageActivity`): a new value reads the neighbours again. */
  revision: number;
  show: readonly WorkNeighbour[];
  navigate(section: LedgerSection): void;
}) {
  const data = useQuietRead(async () => overviewSummary.parse(await call("workspace.overview", { clientId, contractId, month })),
    `${clientId}\n${contractId}\n${month}`, revision, "Месяц договора не прочитан.");
  const views: Record<WorkNeighbour, () => Resource<NearView>> = {
    month: () => nearOf(data, nearMonth), invoices: () => nearOf(data, nearInvoices), expenses: () => nearOf(data, nearExpenses),
  };
  return <>{show.map(id => <WatchedNearCard key={id} title={titles[id]} subject={readFor(data)} data={views[id]()} onOpen={() => navigate(id)} />)}</>;
}
