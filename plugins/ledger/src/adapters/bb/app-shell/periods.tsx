import { dryPage, periodsRpcSchemas as schemas } from "../../../core/periods/contract.ts";
import { Notice } from "../../../ui/kit/notice.tsx";
import { PeriodsScreen, type PeriodActions } from "../../../ui/periods/index.tsx";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

/** «Периоды» (K3a, K3b): the state and the guard, and the quarter's closing without filing and its reopening. */
export function ConnectedPeriods({ call, session, navigate }: LedgerScreenProps) {
  if (!session.scopes.includes("archive")) return <Notice tone="warning">Периоды доступны с правом на архив.</Notice>;
  return <PeriodsData call={call} navigate={navigate} />;
}

function PeriodsData({ call, navigate }: Pick<LedgerScreenProps, "call" | "navigate">) {
  const { data: view, refresh: refreshView } = useFinanceData(async () => schemas["periods.view"].output.parse(await call("periods.view", {})));
  const { data: check, refresh: refreshCheck } = useFinanceData(async () => schemas["periods.check"].output.parse(await call("periods.check", {})));
  const refresh = async () => { await Promise.all([refreshView(), refreshCheck()]); };
  // K3b: the quarter's closing without filing and its reopening, each through its preview and token.
  const actions: PeriodActions = {
    previewClose: async (year, quarter) => schemas["periods.previewCloseQuarter"].output.parse(await call("periods.previewCloseQuarter", { year, quarter })),
    close: async (year, quarter, confirmation) => { await call("periods.closeQuarter", { year, quarter, confirmation }); await refresh(); },
    previewReopen: async (year, quarter) => schemas["periods.previewReopenQuarter"].output.parse(await call("periods.previewReopenQuarter", { year, quarter })),
    reopen: async (year, quarter, reason, confirmation) => { await call("periods.reopenQuarter", { year, quarter, reason, confirmation }); await refresh(); },
    previewReleaseYear: async year => schemas["periods.previewReleaseYear"].output.parse(await call("periods.previewReleaseYear", { year })),
    releaseYear: async (year, confirmation) => { await call("periods.releaseYear", { year, confirmation }); await refresh(); },
  };
  // K3c-1: a period's lines «отказал бы» beyond the latest, in portions.
  const loadDry = async (year: number, quarter: number | null, after: string) =>
    schemas["periods.dry"].output.parse(await call("periods.dry", { year, quarter, after, limit: dryPage }));
  return <PeriodsScreen view={view} check={check} actions={actions} loadDry={loadDry} open={section => navigate(section as Parameters<typeof navigate>[0])} />;
}
