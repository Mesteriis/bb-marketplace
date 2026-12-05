import { radarRpcSchemas as schemas } from "../../../core/radar/contract.ts";
import { Notice } from "../../../ui/kit/notice.tsx";
import { RadarScreen } from "../../../ui/radar/index.tsx";
import { LedgerClientError } from "../client/index.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

/** The server's own text for a refused change, the client's general text otherwise. */
async function explained<T>(request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    if (error instanceof LedgerClientError && error.reason) throw new Error(error.reason);
    throw error;
  }
}

/** «Фискальный радар»: the radar.* RPC behind the screen. */
export function ConnectedRadar({ call, session }: LedgerScreenProps) {
  if (!session.scopes.includes("archive")) return <Notice tone="warning">Фискальный радар доступен с правом на архив.</Notice>;
  return <RadarData call={call} />;
}

function RadarData({ call }: Pick<LedgerScreenProps, "call">) {
  const { data: findings, refresh: refreshFindings } = useFinanceData(async () =>
    schemas["radar.findings"].output.parse(await call("radar.findings", {})));
  const { data: runs, refresh: refreshRuns } = useFinanceData(async () => schemas["radar.runs"].output.parse(await call("radar.runs", {})));
  const refreshAll = () => Promise.all([refreshFindings(), refreshRuns()]);
  return <RadarScreen findings={findings} runs={runs}
    decide={async (id, decision, until) => {
      await explained(call("radar.decide", { id, decision, until }));
      await refreshAll();
    }}
    previewRule={async (id, rule) => schemas["radar.previewRule"].output.parse(await explained(call("radar.previewRule", { id, rule })))}
    saveRule={async (id, rule, confirmation) => {
      await explained(call("radar.saveRule", { id, rule, confirmation }));
      await refreshAll();
    }}
    previewEnd={async (id, until) => schemas["radar.previewEnd"].output.parse(await explained(call("radar.previewEnd", { id, until })))}
    endRule={async (id, until, confirmation) => {
      await explained(call("radar.endRule", { id, until, confirmation }));
      await refreshAll();
    }}
    runNow={async () => {
      await explained(call("radar.runNow", {}));
      await refreshAll();
    }}
    saveSettings={async settings => {
      await explained(call("radar.saveSettings", settings));
      await refreshAll();
    }} />;
}
