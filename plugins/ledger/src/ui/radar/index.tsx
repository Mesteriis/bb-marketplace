import { useMemo, useState } from "react";
import type { FindingView, RadarRunsView, RadarSettings } from "../../core/radar/contract.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Disclosure } from "../kit/disclosure.tsx";
import { Notice } from "../kit/notice.tsx";
import { Tabs } from "../kit/tabs.tsx";
import { FindingCard, type FindingActions } from "./finding.tsx";
import { RunsBlock } from "./runs.tsx";
import "./radar.css";

export type Data<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
export type RunsData = RadarRunsView;

export interface RadarScreenProps extends FindingActions {
  findings: Data<{ queue: readonly FindingView[]; decided: readonly FindingView[] }>;
  runs: Data<RunsData>;
  runNow(): Promise<void>;
  saveSettings(settings: RadarSettings): Promise<void>;
}

const tabs = [{ id: "laws", label: "Изменения законов" }, { id: "runs", label: "Запуски и источники" }] as const;

/** «Фискальный радар»: verified changes of the law in the owner's queue, the runs of the agents and their sources. */
export function RadarScreen(props: RadarScreenProps) {
  const [tab, setTab] = useState<string>("laws");
  const queued = props.findings.status === "ready" ? props.findings.value.queue.length : 0;
  const catalog = useMemo(() => new Map(props.runs.status === "ready" ? props.runs.value.catalog.map(row => [row.id, row.quantity]) : []),
    [props.runs]);
  return <section className="ledger-radar" aria-label="Фискальный радар">
    <Tabs label="Фискальный радар" tabs={tabs.map(item => item.id === "laws" ? { ...item, count: queued } : item)} active={tab} onChange={setTab}>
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
      {tab === "runs" && <>
        {props.runs.status === "loading" && <p role="status">Загрузка запусков…</p>}
        {props.runs.status === "error" && <Notice tone="error">{props.runs.message}</Notice>}
        {props.runs.status === "ready" && <RunsBlock data={props.runs.value} runNow={props.runNow} saveSettings={props.saveSettings} />}
      </>}
    </Tabs>
  </section>;
}
