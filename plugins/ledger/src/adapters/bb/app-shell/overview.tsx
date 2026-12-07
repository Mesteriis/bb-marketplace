import { calendarEntry } from "../../../core/time/contract.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { activityRow } from "../../../core/workspace/activity.ts";
import { overviewSummary } from "../../../core/workspace/overview.ts";
import type { RegistryRecord } from "../../../core/registry/model.ts";
import { Overview, RadarCard, RecentEvents } from "../../../ui/overview/index.tsx";
import { radarRpcSchemas } from "../../../core/radar/contract.ts";
import { contractReviewRpcSchemas } from "../../../core/contract-review/contract.ts";
import { contractActionRpcSchemas } from "../../../core/contract-review/package-run.ts";
import { PackageDeadlines, ReviewsReady } from "../../../ui/contract-review/pending.tsx";
import { monthSummary } from "../../../ui/work/time-format.ts";
import { monthTitle } from "../../../ui/kit/dates.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import { eventDetail } from "./activity.tsx";
import type { LedgerScreenProps } from "./index.ts";
import type { z } from "zod";
import type { reportingSchema } from "./reporting-contract.ts";

type Reporting = z.output<typeof reportingSchema>;
type Project = Extract<RegistryRecord, { kind: "project" }>;

function useEvents(call: LedgerScreenProps["call"], allowed = true) {
  return useFinanceData(async () => allowed ? activityRow.array().parse(await call("workspace.activity", {}))
    .slice(0, 5).map(event => ({ id: event.id, title: event.title, detail: eventDetail(event) })) : []).data;
}

/** The radar's summary (`radar.summary`, the archive right): the same data as its main chat's header. */
function useRadarSummary(call: LedgerScreenProps["call"], allowed = true): RadarSummary | undefined {
  const data = useFinanceData(async () => allowed ? radarRpcSchemas["radar.summary"].output.parse(await call("radar.summary", {})) : null).data;
  return data.status !== "ready" ? data : data.value ? { status: "ready", value: data.value } : undefined;
}
type RadarSummary = Parameters<typeof RadarCard>[0]["summary"];

/** Ready contract assessments the owner has not opened (`contractReview.pending`, the registry right). */
export function ConnectedReviews({ call, navigate, setContext, allowed }: Pick<LedgerScreenProps, "call" | "navigate" | "setContext"> & { allowed: boolean }) {
  const data = useFinanceData(async () => allowed ? contractReviewRpcSchemas["contractReview.pending"].output.parse(await call("contractReview.pending", {})).items : []).data;
  const deadlines = useFinanceData(async () => allowed ? contractActionRpcSchemas["contractActions.pending"].output.parse(await call("contractActions.pending", {})).items : []).data;
  const open = (item: { clientId: string; clientName: string; contractId: string; reference: string }) => {
    setContext(current => ({ ...current, client: { id: item.clientId, label: item.clientName },
      contract: { id: item.contractId, label: item.reference }, project: undefined, reviewTab: true }));
    navigate("contracts");
  };
  return <>
    {data.status === "ready" && <ReviewsReady items={data.value} onOpen={open} />}
    {deadlines.status === "ready" && <PackageDeadlines items={deadlines.value} onOpen={open} />}
  </>;
}

/** Without a chosen contract: the radar's summary and the last events of the whole workspace. */
export function ConnectedEvents({ call, navigate, setContext, session }: Pick<LedgerScreenProps, "call" | "navigate"> & Partial<Pick<LedgerScreenProps, "setContext" | "session">>) {
  const radar = useRadarSummary(call);
  return <>
    {setContext && session && <ConnectedReviews call={call} navigate={navigate} setContext={setContext} allowed={session.scopes.includes("registry")} />}
    {radar && <RadarCard summary={radar} onOpen={() => navigate("radar")} />}
    <RecentEvents events={useEvents(call)} onHistory={() => navigate("history")} />
  </>;
}

type Hours = { total: string; projects: readonly { id: string; name: string; time: string }[] };
// Hours of a contract's month for the session: the time calendar reads Jira, so the overview reads it once per month
// and asks again only on «Обновить часы» (or in a new session).
const hoursCache = new WeakMap<LedgerScreenProps["session"], Map<string, Promise<Hours>>>();

function sessionHours(session: LedgerScreenProps["session"], key: string, read: () => Promise<Hours>, fresh = false) {
  const known = hoursCache.get(session) ?? new Map<string, Promise<Hours>>();
  hoursCache.set(session, known);
  const cached = known.get(key);
  if (cached && !fresh) return cached;
  const promise = read();
  promise.catch(() => { if (known.get(key) === promise) known.delete(key); });
  known.set(key, promise);
  return promise;
}

type OverviewProps = Pick<LedgerScreenProps, "call" | "session" | "navigate" | "setContext"> & {
  month: string; timeZone: string; clientId: string; contractId: string; subtitle: string;
  /** Absent without the archive right: no account, payments or tax dates then. */
  reporting?: Reporting; projects: readonly Project[]; accountId: string;
};

/** Loads the overview of the chosen contract; the last events do not depend on the month and are read once. */
export function ConnectedOverview(props: OverviewProps) {
  const archive = props.session.scopes.includes("archive");
  const events = useEvents(props.call, archive);
  const radar = useRadarSummary(props.call, archive);
  return <>
    <ConnectedReviews call={props.call} navigate={props.navigate} setContext={props.setContext} allowed={props.session.scopes.includes("registry")} />
    <MonthOverview key={props.month} {...props} events={archive ? events : undefined} radar={archive ? radar : undefined} />
  </>;
}

function MonthOverview({ call, session, navigate, setContext, month, timeZone, clientId, contractId, subtitle, reporting, projects, accountId, events, radar }:
  OverviewProps & { events?: ReturnType<typeof useEvents>; radar?: RadarSummary }) {
  const canTime = session.scopes.includes("time");
  const { data: summary } = useFinanceData(async () =>
    overviewSummary.parse(await call("workspace.overview", { clientId, contractId, month })));
  const readHours = async () => {
    const calendar = await call("time.calendar", { view: "month", anchor: `${month}-01` }) as { entries: unknown[] };
    // Spent time as on «Время и встречи»: submitted Ledger time and time already in Jira or MacTower, of this contract.
    const rows = calendar.entries.map(row => calendarEntry.parse(row))
      .filter(row => row.target?.contractId === contractId && (row.state === "submitted" || row.origin !== "ledger"));
    return monthSummary(rows, id => projects.find(project => project.id === id)?.name ?? id);
  };
  const key = `${contractId}:${month}`;
  const { data: hours, refresh } = useFinanceData(() => canTime ? sessionHours(session, key, readHours) : Promise.resolve({ total: "", projects: [] }));
  const payments = reporting?.insights[0]?.payments;
  return <Overview subtitle={subtitle} month={month} today={civilDay(new Date(), timeZone)}
    account={accountId} summary={summary}
    unpaid={payments && { unpaid: payments.unpaid, partial: payments.partial }}
    taxDates={reporting?.taxDates.map(row => row.on)}
    hours={canTime ? hours : undefined} events={events} radar={radar}
    onRefreshHours={canTime ? () => {
      void sessionHours(session, key, readHours, true);
      void refresh();
    } : undefined}
    navigate={(target, rowMonth) => {
      // A row opens its own month; meeting rows lead to the queue itself.
      setContext(current => ({ ...current,
        ...rowMonth && rowMonth !== current.period?.id ? { period: { id: rowMonth, label: monthTitle(rowMonth) } } : {},
        ...target === "time" ? { timeTab: "meetings" as const } : {},
        ...target === "compensation" ? { expenseFilter: "compensation" as const } : {} }));
      navigate(target === "compensation" ? "expenses" : target);
    }} />;
}
