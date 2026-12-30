import { SPECIALIST_ROLE, specialistCauseLabel } from "../../core/domain/pipeline-specialist.ts";
import { useState, type ReactNode } from "react";
import type { RunUsage, UsageReading, UsageTotals } from "../../core/application/view/pipeline-usage.ts";
import { usageWords as u } from "../i18n/ru/pipeline.ts";
import { plural } from "../i18n/plural.ts";
import type { UseExecutorThread } from "../right-pane/ports.ts";
import { RoleObservationBody } from "../right-pane/role-observation.tsx";
import { rightT } from "../right-pane/tab-frame.tsx";
import { useRead } from "../state/use-read.ts";
import { Thread } from "./manage-menu.tsx";
import type { Card, PipelinePort, StageMark, UsageAttempt } from "./port.ts";

const fmt = new Intl.NumberFormat("ru");
const time = new Intl.DateTimeFormat("ru", { dateStyle: "short", timeStyle: "short" });
const value = (n: number | null | undefined) => n == null ? u.noData : fmt.format(n);
const newCount = (n: number | null | undefined) => n == null ? u.noData : `${value(n)} ${plural(n, u.newTokens)}`;
type Body = Pick<UsageTotals, "knownTokens" | "newTokens" | "cacheRead" | "reasons" | "observedAt">;
type OpenThread = (open: () => void) => void;
type Threads = { readonly useThread?: UseExecutorThread | undefined; readonly onOpenThread?: OpenThread | undefined };
type ReadRole = { readonly roleAttempt?: PipelinePort["roleAttempt"]; readonly roleReadKey?: number | undefined };

function Numbers({ totals }: { totals: Body | undefined }) {
  return <span className="ip-usage-counts"><strong>{newCount(totals?.newTokens)}</strong>
    {totals?.cacheRead != null && <>{" "}<small>{value(totals.cacheRead)} {u.cacheRead}</small></>}</span>;
}

function Details({ totals, stale, children }: { totals: UsageTotals | null | undefined; stale?: boolean | undefined; children: ReactNode }) {
  return <details className="ip-usage">
    <summary>{totals === null ? u.unavailable : <>{u.title} · <Numbers totals={totals}/></>}{totals?.incomplete && <small> · {u.incomplete}</small>}
      {stale && <small> · {u.last}{totals?.observedAt != null && ` · ${date(totals.observedAt)}`}</small>}</summary>
    <div className="ip-usage-content">{children}</div>
  </details>;
}

const date = (at: number) => at <= 8_640_000_000_000_000 ? time.format(at) : u.noData;

function LastReading({ at }: { at?: number | null | undefined }) {
  return <small>{u.last}{at != null && ` · ${date(at)}`}</small>;
}

function Notes({ data }: { data: Body }) {
  if (data.reasons.length === 0) return null;
  const stale = data.reasons.includes("unavailable") && data.observedAt !== null;
  return <>{stale && <LastReading at={data.observedAt}/>}<small>{data.reasons.map((reason) => u.reasons[reason]).join(" · ")}</small></>;
}

function OpenUsageThread({ useThread, id, onOpenThread }: { useThread: UseExecutorThread; id: string; onOpenThread?: OpenThread | undefined }) {
  const [failed, fail] = useState(false);
  return <><Thread useThread={useThread} id={id} onOpen={(open) => {
    const follow = () => { void Promise.resolve().then(open).then(() => fail(false), () => fail(true)); };
    if (onOpenThread) onOpenThread(follow);
    else follow();
  }}/>{failed && <small role="alert">{u.openError}</small>}</>;
}

function RawTotal({ data }: { data: Body }) {
  return data.knownTokens === null ? null : <small>{u.raw} · {value(data.knownTokens)}</small>;
}

function ReadingDetails({ reading }: { reading: UsageReading }) {
  const { window } = reading;
  return <>
    <Numbers totals={reading}/>
    <RawTotal data={reading}/>
    {reading.cacheWrite !== null && <small>{value(reading.cacheWrite)} {u.cacheWrite}</small>}
    {window && <small>{u.window} · {value(window.used)} / {value(window.capacity)}
      {window.estimated && ` · ${u.estimated}`}{window.percent !== null && ` · ${value(window.percent)} %`}</small>}
    {reading.measuredTurns > 0 && <small>{u.turns} · {reading.measuredTurns}</small>}
    {reading.turnCoverageUnknown && <small>{u.coverage}</small>}
    <Notes data={reading}/>
  </>;
}

function Reports({ attempt }: { attempt: UsageAttempt }) {
  return [attempt.report, ...attempt.lateReports].flatMap((report, index) => report === null ? [] : [
    <p key={index}>{report.late ? u.lateReport : u.report} · {u.results[report.result]}{report.summary && ` · ${report.summary}`}</p>,
  ]);
}

function Unusual({ attempt }: { attempt: UsageAttempt }) {
  if (!attempt.unusual) return null;
  const comparison = attempt.comparison;
  return <><em>{u.unusual}</em>{comparison && <small>{u.compared(value(comparison.median), comparison.samples)}</small>}</>;
}

function AttemptRole({ attempt, read, revision }: { attempt: UsageAttempt; read: NonNullable<PipelinePort["roleAttempt"]>; revision: number | undefined }) {
  const [open, setOpen] = useState(false);
  const { data, failed } = useRead(open ? () => read(attempt.taskId, attempt.attemptId) : undefined, String(revision ?? ""), attempt.attemptId);
  return <details data-part="role-observation" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{rightT("right.roleObservation.title")}</summary>
    {failed || data === null ? <p>{rightT("right.roleObservation.unknown")}</p> : open && data === undefined ? <p>{rightT("common.loading")}</p> : null}
    {data && <>
      {data.version && <p>{rightT("right.attempt.roleVersion")} {data.version.version} · {rightT("right.attempt.profileRevision")} {data.version.profileRevisionId}</p>}
      <RoleObservationBody t={rightT} observation={data.observation} />
    </>}
  </details>;
}

function AttemptRow({ attempt, useThread, onOpenThread, roleAttempt, roleReadKey }: { attempt: UsageAttempt } & Threads & ReadRole) {
  const { reading, threadRef, provider, model } = attempt;
  const effective = reading?.model ?? model;
  return <li>
    <b>{u[attempt.kind]} · {u.attempt.toLowerCase()} №{attempt.attemptNo}{attempt.round !== null && ` · круг ${attempt.round}`}
      {attempt.step !== null && ` · шаг ${attempt.step + 1}`}</b>
    {attempt.specialist ? <small>{SPECIALIST_ROLE.name} · 1 из 1{attempt.specialist.cause && ` · ${specialistCauseLabel(attempt.specialist.cause)}`}</small>
      : attempt.roleTitle && <small>{attempt.roleTitle}</small>}
    {attempt.startedAt !== null && <small>{date(attempt.startedAt)}</small>}
    {effective && <small>{[provider, effective].filter(Boolean).join(" · ")} · {reading?.model ? u.observed : u.assigned}</small>}
    {reading?.fallback && <small>{u.switched} · {reading.fallback.original} → {reading.fallback.fallback}</small>}
    <Unusual attempt={attempt}/>
    {reading ? <ReadingDetails reading={reading}/> : <small>{u.noData}</small>}
    <Reports attempt={attempt}/>
    {roleAttempt && <AttemptRole attempt={attempt} read={roleAttempt} revision={roleReadKey}/>}
    {threadRef && useThread && <OpenUsageThread useThread={useThread} id={threadRef.threadId} onOpenThread={onOpenThread}/>}
  </li>;
}

export function CardUsage({ total, attempts, useThread, stale, onOpenThread, roleAttempt, roleReadKey }: {
  total?: UsageTotals | null | undefined; attempts: readonly UsageAttempt[]; stale?: boolean | undefined;
} & Threads & ReadRole) {
  return <Details totals={total} stale={stale}>
    {total && <><small>{u.measured(total.measured, total.sources)}</small><RawTotal data={total}/><Notes data={total}/></>}
    {attempts.length > 0 && <ol>{attempts.map((attempt) => <AttemptRow key={attempt.attemptId} attempt={attempt} useThread={useThread}
      onOpenThread={onOpenThread} roleAttempt={roleAttempt} roleReadKey={roleReadKey}/>)}</ol>}
  </Details>;
}

function Breakdown({ title, rows, label }: {
  title: string; rows: RunUsage["stages"]; label?: (key: string) => string | undefined;
}) {
  if (rows.length === 0) return null;
  return <div><b>{title}</b><ul>{rows.map((row) => <li key={row.key}>
    {label?.(row.key) ?? row.label} · <Numbers totals={row}/><Notes data={row}/>
  </li>)}</ul></div>;
}

export function RunUsagePanel({ usage, attempts, stages, cards, useThread, stale, roleAttempt, roleReadKey }: {
  usage: RunUsage; attempts: readonly UsageAttempt[]; stages: readonly StageMark[]; cards: readonly Card[]; stale?: boolean | undefined;
} & Threads & ReadRole) {
  const byId = new Map(attempts.map((attempt) => [attempt.attemptId, attempt]));
  const stageNames = new Map(stages.map(({ key, title }) => [key, title]));
  const cardNames = new Map(cards.map(({ cardId, title, no }) => [cardId, `№${no} · ${title}`]));
  const largest = usage.largest.flatMap((id) => byId.get(id) ?? []);
  return <Details totals={usage.total} stale={stale}>
    <small>{u.measured(usage.attempts.measured, usage.attempts.sources)}</small>
    <RawTotal data={usage.total}/><Notes data={usage.total}/>
    <div><b>{u.mains}</b> · <Numbers totals={usage.mains.total}/>
      <ul>{usage.mains.rows.map((row) => <li key={row.threadId ?? ""}>
        <ReadingDetails reading={row.reading}/>
        {row.threadRef && useThread && <OpenUsageThread id={row.threadRef.threadId} useThread={useThread}/>}
      </li>)}</ul>
    </div>
    {usage.stages.length > 0 && <div><b>{u.stages}</b>
      {usage.stages.map((stage) => <details key={stage.key}>
        <summary>{stageNames.get(stage.key) ?? stage.label} · <Numbers totals={stage}/></summary>
        <Notes data={stage}/>
        <ol>{attempts.filter((attempt) => attempt.stageKey === stage.key)
          .map((attempt) => <AttemptRow key={attempt.attemptId} attempt={attempt} useThread={useThread}
            roleAttempt={roleAttempt} roleReadKey={roleReadKey}/>)}</ol>
      </details>)}
    </div>}
    <Breakdown title={u.cards} rows={usage.cards} label={(key) => cardNames.get(key)}/>
    <Breakdown title={u.roles} rows={usage.roles}/>
    <Breakdown title={u.models} rows={usage.models}/>
    {largest.length > 0 && <div><b>{u.largest}</b><ol>{largest.map((row) => <li key={row.attemptId}>
      {cardNames.get(row.cardId ?? "") ?? stageNames.get(row.stageKey) ?? row.stageKey} · {u.attempt.toLowerCase()} №{row.attemptNo}
      {" · "}<Numbers totals={row.reading}/><Unusual attempt={row}/>
    </li>)}</ol></div>}
  </Details>;
}
