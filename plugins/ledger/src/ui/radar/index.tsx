import { useMemo, useState } from "react";
import type { FindingView, RadarHeaderView, RadarRunsView, RadarSettings } from "../../core/radar/contract.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Disclosure } from "../kit/disclosure.tsx";
import { Notice } from "../kit/notice.tsx";
import { Tabs } from "../kit/tabs.tsx";
import { FindingCard, type FindingActions } from "./finding.tsx";
import { RadarHeaderRow } from "./header.tsx";
import { RunsBlock } from "./runs.tsx";
import type { OpportunityLists, QuestionnaireView } from "../../core/radar/opportunity-contract.ts";
import type { Questionnaire } from "../../core/radar/questionnaire.ts";
import { OpportunitiesTab, type OpportunityActions } from "./opportunity.tsx";
import { profileGaps } from "./opportunity-model.ts";
import { ProfileTab } from "./profile.tsx";
import "./radar.css";

export type Data<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
export type RunsData = RadarRunsView;

export interface RadarScreenProps extends FindingActions, OpportunityActions {
  findings: Data<{ queue: readonly FindingView[]; decided: readonly FindingView[] }>;
  /** The radar's current state (`radar.summary`): what the main chat's header shows, here in Ledger. */
  summary: Data<{ today: string; header: RadarHeaderView }>;
  runs: Data<RunsData>;
  runNow(): Promise<void>;
  /** Resolves with what changed for the existing threads' visibility, if «show the threads» switched. */
  saveSettings(settings: RadarSettings): Promise<{ updated: number; failed: number } | null>;
  opportunities: Data<OpportunityLists>;
  questionnaire: Data<QuestionnaireView>;
  runOpportunities(): Promise<void>;
  saveQuestionnaire(form: Questionnaire): Promise<void>;
  /** Opens a radar thread in BB. */
  openThread(threadId: string): Promise<void>;
  /** Creates the main chat now. */
  mainThread(): Promise<void>;
}

const tabs = [{ id: "laws", label: "Изменения законов" }, { id: "opportunities", label: "Возможности" }, { id: "profile", label: "Профиль" },
  { id: "runs", label: "Запуски и источники" }] as const;

/** «Фискальный радар»: verified changes of the law and opportunities in the owner's queues, the owner's questionnaire,
 * the runs of the agents and their sources. */
export function RadarScreen(props: RadarScreenProps) {
  const [tab, setTab] = useState<string>("laws");
  const queued = props.findings.status === "ready" ? props.findings.value.queue.length : 0;
  const offered = props.opportunities.status === "ready" ? props.opportunities.value.queue.length : 0;
  const catalog = useMemo(() => new Map(props.runs.status === "ready" ? props.runs.value.catalog.map(row => [row.id, row.quantity]) : []),
    [props.runs]);
  return <section className="ledger-radar" aria-label="Фискальный радар">
    {props.summary.status === "ready" && <RadarHeaderRow header={props.summary.value.header} openThread={id => void props.openThread(id)} />}
    <Tabs label="Фискальный радар" tabs={tabs.map(item => item.id === "laws" ? { ...item, count: queued }
      : item.id === "opportunities" ? { ...item, count: offered } : item)} active={tab} onChange={setTab}>
      {tab === "laws" && <>
        {props.findings.status === "loading" && <p role="status">Загрузка находок…</p>}
        {props.findings.status === "error" && <Notice tone="error">{props.findings.message}</Notice>}
        {props.findings.status === "ready" && <>
          <section className="ledger-radar-block" aria-label="Очередь">
            <h2>Очередь</h2>
            {props.findings.value.queue.length
              ? props.findings.value.queue.map(view => <FindingCard key={view.finding.id} view={view} catalog={catalog} actions={props} />)
              : <EmptyState>Новых подтверждённых изменений нет.</EmptyState>}
          </section>
          {props.findings.value.decided.length > 0 && <Disclosure label={`Решённые: ${props.findings.value.decided.length}`}>
            <div className="ledger-radar-block">
              {props.findings.value.decided.map(view => <FindingCard key={view.finding.id} view={view} catalog={catalog} actions={props} />)}
            </div>
          </Disclosure>}
        </>}
      </>}
      {tab === "opportunities" && <OpportunitiesTab lists={props.opportunities} actions={props} run={props.runOpportunities}
        active={props.runs.status === "ready" && props.runs.value.opportunityActive}
        configured={props.runs.status !== "ready" || props.runs.value.settings.projectId !== null}
        gaps={props.questionnaire.status === "ready" ? profileGaps(props.questionnaire.value.profile) : []} />}
      {tab === "profile" && <ProfileTab data={props.questionnaire} save={props.saveQuestionnaire} />}
      {tab === "runs" && <>
        {props.runs.status === "loading" && <p role="status">Загрузка запусков…</p>}
        {props.runs.status === "error" && <Notice tone="error">{props.runs.message}</Notice>}
        {props.runs.status === "ready" && <RunsBlock data={props.runs.value} runNow={props.runNow} saveSettings={props.saveSettings}
          openThread={props.openThread} mainThread={props.mainThread} />}
      </>}
    </Tabs>
  </section>;
}
