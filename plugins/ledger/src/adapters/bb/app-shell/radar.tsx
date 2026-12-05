import { radarRpcSchemas as schemas } from "../../../core/radar/contract.ts";
import { opportunityRpcSchemas as opportunitySchemas } from "../../../core/radar/opportunity-contract.ts";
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
  const { data: opportunities, refresh: refreshOpportunities } = useFinanceData(async () =>
    opportunitySchemas["radar.opportunities"].output.parse(await call("radar.opportunities", {})));
  const { data: questionnaire, refresh: refreshQuestionnaire } = useFinanceData(async () =>
    opportunitySchemas["radar.questionnaire"].output.parse(await call("radar.questionnaire", {})));
  const { data: summary, refresh: refreshSummary } = useFinanceData(async () =>
    schemas["radar.summary"].output.parse(await call("radar.summary", {})));
  const refreshAll = () => Promise.all([refreshFindings(), refreshRuns(), refreshOpportunities(), refreshSummary()]);
  return <RadarScreen findings={findings} summary={summary} runs={runs} opportunities={opportunities} questionnaire={questionnaire}
    openThread={async threadId => {
      await explained(call("radar.openThread", { threadId }));
    }}
    mainThread={async () => {
      await explained(call("radar.mainThread", {}));
      await refreshRuns();
    }}
    decideOpportunity={async (id, decision, until, reason, note, scope, filedOn) => {
      const result = opportunitySchemas["radar.decideOpportunity"].output.parse(await explained(call("radar.decideOpportunity",
        { id, decision, until, reason, note, scope, filedOn })));
      await refreshOpportunities();
      return result.warning;
    }}
    checkDocument={async (id, index, done) => {
      await explained(call("radar.checkDocument", { id, index, done }));
      await refreshOpportunities();
    }}
    runOpportunities={async () => {
      await explained(call("radar.runOpportunities", {}));
      await refreshAll();
    }}
    saveQuestionnaire={async form => {
      await explained(call("radar.saveQuestionnaire", form));
      await Promise.all([refreshQuestionnaire(), refreshOpportunities()]);
    }}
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
      const result = schemas["radar.saveSettings"].output.parse(await explained(call("radar.saveSettings", settings)));
      await refreshAll();
      return result.visibility;
    }} />;
}
