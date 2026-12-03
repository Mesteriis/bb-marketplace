import type { ReactNode } from "react";
import type { z } from "zod";
import { activityRow, monthCheck } from "../../../core/workspace/activity.ts";
import type { CloseFacts } from "../../../ui/billing-archive/close-steps.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

type Access = Pick<LedgerScreenProps, "call" | "session">;
type CheckSelection = { month?: string; contractId?: string };
type Events = z.output<typeof activityRow>[];

function useChecks({ call, session, month, contractId }: Access & CheckSelection) {
  return useFinanceData(async () => month && contractId && session.scopes.includes("archive")
    ? monthCheck.array().parse(await call("workspace.monthChecks", { month, contractId })) : []);
}

export function eventDetail(event: Events[number]) {
  return [event.at?.slice(0, 10), event.detail].filter(Boolean).join(" · ");
}

export type CheckId = z.output<typeof monthCheck>["id"];

/** The section where the owner settles a month check. */
export function checkSection(id: CheckId) {
  return id === "meetings" ? "time" as const : id;
}

/** Loads the month's checks for the close path; the path shows them as its steps. */
export function MonthChecks(props: Access & {
  month: string; contractId: string; children: (ready: boolean, checks: CloseFacts["checks"]) => ReactNode;
}) {
  const { data } = useChecks(props);
  const ready = data.status === "ready" && data.value.length > 0 && data.value.every(check => check.completed);
  return <>{props.children(ready, data)}</>;
}
