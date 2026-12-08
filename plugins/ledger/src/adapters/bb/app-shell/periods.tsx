import { periodsRpcSchemas as schemas } from "../../../core/periods/contract.ts";
import { Notice } from "../../../ui/kit/notice.tsx";
import { PeriodsScreen } from "../../../ui/periods/index.tsx";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

/** «Периоды» (K3a): periods.view and periods.check behind the screen — reading only. */
export function ConnectedPeriods({ call, session, navigate }: LedgerScreenProps) {
  if (!session.scopes.includes("archive")) return <Notice tone="warning">Периоды доступны с правом на архив.</Notice>;
  return <PeriodsData call={call} navigate={navigate} />;
}

function PeriodsData({ call, navigate }: Pick<LedgerScreenProps, "call" | "navigate">) {
  const { data: view } = useFinanceData(async () => schemas["periods.view"].output.parse(await call("periods.view", {})));
  const { data: check } = useFinanceData(async () => schemas["periods.check"].output.parse(await call("periods.check", {})));
  return <PeriodsScreen view={view} check={check} open={section => navigate(section as Parameters<typeof navigate>[0])} />;
}
