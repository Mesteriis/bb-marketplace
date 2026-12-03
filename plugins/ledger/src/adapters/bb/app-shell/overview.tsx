import { calendarEntry } from "../../../core/time/contract.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { activityRow } from "../../../core/workspace/activity.ts";
import { overviewSummary } from "../../../core/workspace/overview.ts";
import type { RegistryRecord } from "../../../core/registry/model.ts";
import { Overview, RecentEvents } from "../../../ui/overview/index.tsx";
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

/** Without a chosen contract: the last events of the whole workspace. */
export function ConnectedEvents({ call, navigate }: Pick<LedgerScreenProps, "call" | "navigate">) {
  return <RecentEvents events={useEvents(call)} onHistory={() => navigate("history")} />;
}

/** Loads the overview of the chosen contract's month; the screen itself is `ui/overview`. */
export function ConnectedOverview({ call, session, navigate, setContext, month, timeZone, clientId, contractId, subtitle, reporting, projects, accountId }:
  Pick<LedgerScreenProps, "call" | "session" | "navigate" | "setContext"> & {
    month: string; timeZone: string; clientId: string; contractId: string; subtitle: string;
    /** Absent without the archive right: no account, payments or tax dates then. */
    reporting?: Reporting; projects: readonly Project[]; accountId: string;
  }) {
  const canTime = session.scopes.includes("time");
  const { data: summary } = useFinanceData(async () =>
    overviewSummary.parse(await call("workspace.overview", { clientId, contractId, month })));
  const { data: hours } = useFinanceData(async () => {
    if (!canTime) return { total: "", projects: [] };
    const calendar = await call("time.calendar", { view: "month", anchor: `${month}-01` }) as { entries: unknown[] };
    // Spent time as on «Время и встречи»: submitted Ledger time and time already in Jira or MacTower, of this contract.
    const rows = calendar.entries.map(row => calendarEntry.parse(row))
      .filter(row => row.target?.contractId === contractId && (row.state === "submitted" || row.origin !== "ledger"));
    return monthSummary(rows, id => projects.find(project => project.id === id)?.name ?? id);
  });
  const events = useEvents(call, session.scopes.includes("archive"));
  const payments = reporting?.insights[0]?.payments;
  return <Overview subtitle={subtitle} month={month} today={civilDay(new Date(), timeZone)}
    account={accountId} summary={summary}
    unpaid={payments && { unpaid: payments.unpaid, partial: payments.partial }}
    taxDates={reporting?.taxDates.map(row => row.on)}
    hours={canTime ? hours : undefined} events={session.scopes.includes("archive") ? events : undefined}
    navigate={(target, rowMonth) => {
      // A row opens its own month; meeting rows lead to the queue itself.
      setContext(current => ({ ...current,
        ...rowMonth && rowMonth !== current.period?.id ? { period: { id: rowMonth, label: monthTitle(rowMonth) } } : {},
        ...target === "time" ? { timeTab: "meetings" as const } : {} }));
      navigate(target);
    }} />;
}
