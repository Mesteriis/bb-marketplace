// The neighbours of a «Работа и счета» sub-page for the wide dashboard's right column
// (docs/specs/2026-12-11-ui-wide-dashboard-design.md, W3b): «Месяц договора», «Счета» and «Расходы и компенсации» in a
// short form, all from the month's own read (`workspace.overview`).
import { useEffect, useMemo, useRef, useState } from "react";
import { overviewSummary, type OverviewSummary } from "../../../core/workspace/overview.ts";
import { nearExpenses, nearInvoices, nearMonth } from "../../../ui/overview/near-model.ts";
import { NearCard, type NearView } from "../../../ui/shell/near.ts";
import type { LedgerSection } from "../../../ui/shell/sections.ts";
import "../../../ui/shell/near.css";

type Call = (method: string, input: object) => Promise<unknown>;
type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
export type WorkNeighbour = "month" | "invoices" | "expenses";

/**
 * Counts the calls a page has finished. A page changes what its neighbours show (a linked payment, a saved expense),
 * so they are read again once the page's calls settle: two different numbers never stand side by side.
 */
export function usePageActivity() {
  const [revision, setRevision] = useState(0);
  /** The same call, counted when it settles; one function for the page's whole life. */
  const watch = useMemo(() => <F extends Call>(call: F): F => ((method: string, input: object) =>
    call(method, input).finally(() => setRevision(value => value + 1))) as F, []);
  return { revision, watch };
}

const titles: Record<WorkNeighbour, string> = { month: "Месяц договора", invoices: "Счета", expenses: "Расходы и компенсации" };
/** How long the page's calls must be quiet before its neighbours are read. */
const quietMs = 300;

/** `call` is the page's own, not the watched one: the neighbours' read does not count as the page's activity. */
export function WorkNeighbours({ call, clientId, contractId, month, revision, unpaid, show, navigate }: {
  call: Call; clientId: string; contractId: string; month: string;
  /** The page's activity (`usePageActivity`): a new value reads the neighbours again. */
  revision: number;
  /** The contract's invoices waiting for payment, from the reporting catalogue the page already read. */
  unpaid?: { unpaid: number; partial: number } | null;
  show: readonly WorkNeighbour[];
  navigate(section: LedgerSection): void;
}) {
  const [data, setData] = useState<Resource<OverviewSummary>>({ status: "loading" });
  // Whatever function the page is given on a render, the read is started by the contract, the month and the activity only.
  const read = useRef(call);
  read.current = call;
  useEffect(() => {
    let current = true;
    // The sums on screen stay until the new ones come: nothing blinks after every action of the page.
    const timer = setTimeout(() => {
      read.current("workspace.overview", { clientId, contractId, month }).then(value => overviewSummary.parse(value)).then(
        value => { if (current) setData({ status: "ready", value }); },
        () => { if (current) setData({ status: "error", message: "Месяц договора не прочитан." }); });
    }, quietMs);
    return () => { current = false; clearTimeout(timer); };
  }, [clientId, contractId, month, revision]);
  const view = (render: (summary: OverviewSummary) => NearView): Resource<NearView> =>
    data.status === "ready" ? { status: "ready", value: render(data.value) } : data;
  const views: Record<WorkNeighbour, () => Resource<NearView>> = {
    month: () => view(nearMonth), invoices: () => view(summary => nearInvoices(summary, unpaid)), expenses: () => view(nearExpenses),
  };
  return <>{show.map(id => <NearCard key={id} title={titles[id]} data={views[id]()} onOpen={() => navigate(id)} />)}</>;
}
