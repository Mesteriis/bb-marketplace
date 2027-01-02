import { OutsideReview, ProjectCheckResult, RuleCheckResults, RuleOffers } from "./project-check-result.tsx";
import { CardReviewFindings } from "./review-findings.tsx";
import { INTRODUCTION_PIPELINE } from "../../core/domain/introduction.ts";
import { SchemeProposal } from "./scheme-proposal.tsx";
import { RequirementChoiceForm } from "./requirement-choice.tsx";
import { ChangeInput } from "./change-input.tsx";
import { ChangeDecision } from "./change-decision.tsx";
import { ChangeHistory } from "./change-history.tsx";
import { matches, RequirementLinks, Requirements } from "./requirements.tsx";
import type { RequirementEvidence } from "../../core/domain/requirement-proof.ts";
import type { PipelinePort } from "./port.ts";
import { useState } from "react";
import { ForecastBatch } from "./forecast-feed.tsx";
import { CardForecast, RunForecast } from "./forecast.tsx";
import { CHOICE_LABELS, recommendation } from "../../core/domain/project-choice.ts";
import { useContext, useLayoutEffect, useRef } from "react";
import { QualityReport } from "./quality-report.tsx";
import { CommandOutput, PreviousCheckFailures } from "./command-output.tsx";
import { ProviderLimit } from "./provider-limit.tsx";
import { projectQuestion, runQuestion } from "./question-source.ts";
import { SurveyQuestions } from "./survey-questions.tsx";
import { finishStartedWords, focusWords, stepRefusalTitle } from "../i18n/ru/pipeline.ts";
import { CurrentPlace, usePlace, useRunScroll } from "./place.ts";
import { StallTitle } from "./stall-title.tsx";
import { QuestionAnswer } from "./question-answer.tsx";
import { Gantt } from "./gantt.tsx";
import { chart, missingProfile, refusedStep, now as runStates } from "../i18n/ru/pipeline.ts";
import { CardIcon } from "./card-icon.tsx";
import { Decision } from "../kit/decision.tsx";
import { words as w, usageWords, states, steps, modes, reasons } from "../i18n/ru/pipeline.ts";
import { Manage, Thread, type Controls } from "./manage-menu.tsx";
import { Columns } from "./columns.tsx";
import { Progress } from "./list.tsx";
import { DeleteRequestMenu } from "./delete-request.tsx";
import { RunTidy } from "./run-tidy.tsx";
import { CardUsage, RunUsagePanel } from "./usage.tsx";
import type { Card, StageMark, Waiting } from "./port.ts";

function ProjectQuestionText({ wait, brief }: { wait: Waiting; brief?: string | undefined }) {
  if (wait.actions.includes("choose")) {
    const candidate = brief ? recommendation(brief).candidate : "";
    return <p>{candidate ? `Рекомендация Штаба: ${candidate}` : "Рекомендация Штаба недоступна."}</p>;
  }
  const text = wait.params?.questions;
  return typeof text === "string" && text.trim() ? <SurveyQuestions text={text} /> : <p>{w.surveyUnavailable}</p>;
}

function waitTitle(wait: Waiting): string {
  if (wait.reason === "profile_missing") return missingProfile(wait.params);
  if (wait.reason === "step_refused") return stepRefusalTitle(wait.params?.code) ?? reasons.step_refused;
  return reasons[wait.reason];
}

type ProjectDetailsLink = { openProjectDetails?: (id: string) => void };

function WaitingFor({ wait, threadId, openProjectDetails, ...controls }: { wait: Waiting; threadId?: string } & Controls & ProjectDetailsLink) {
  const title = wait.reason === "change_damaged" ? controls.data.run.note : projectQuestion(wait);
  return (
    <div className="ip-wait">
      <b>{wait.reason === "run_stalled" ? <StallTitle wait={wait}/> : title ?? waitTitle(wait)}</b>
      {wait.reason === "step_refused" && <p>{refusedStep(wait.params?.code, wait.params)}</p>}
      {wait.reason === "command_unavailable" && typeof wait.params?.command === "string" && (
        <p style={{ overflowWrap: "anywhere" }}>{wait.params.command}</p>
      )}
      {Array.isArray(wait.params?.files) && <p>{wait.params.files.join(", ")}</p>}
      {title && <ProjectQuestionText wait={wait} brief={controls.data.run.projectChoice?.brief} />}
      {wait.reason === "result_ready" && typeof wait.params?.checkedCommands === "number" && typeof wait.params.checkedHead === "string" && (
        <p>Проверено целиком: {wait.params.checkedCommands} команд, коммит <code>{wait.params.checkedHead}</code></p>
      )}
      {wait.reason === "result_ready" && typeof wait.params?.wholeCheckWarning === "string" && <p>{wait.params.wholeCheckWarning}</p>}
      {wait.reason === "result_ready" && controls.data.run.projectCheck &&
        <ProjectCheckResult check={controls.data.run.projectCheck}/>}
      {wait.reason === "result_ready" && <>
        <RuleCheckResults checks={controls.data.run.ruleChecks}/>
        {controls.data.run.previousCardFailures?.map(({ no, title, names, reviewed }) => <section key={no}>
          <b>№{no} · {title}</b>
          <PreviousCheckFailures names={names}/>
          {reviewed && <p>{w.cardCheckReviewAccepted}</p>}
        </section>)}
        <RuleOffers run={controls.data.run} openProjectDetails={openProjectDetails}/>
        <OutsideReview counts={controls.data.run.outsideReview}/>
      </>}
      {!title && controls.data.run.branch && (
        <p>
          {w.branch} · {controls.data.run.branch}
        </p>
      )}
      {["running", "paused", "waiting_owner"].includes(controls.data.run.state) && (
        <Manage {...controls} allowed={wait.actions} threadId={threadId} />
      )}
    </div>
  );
}
function StageStrip({ stages, cards, pick }: { stages: StageMark[]; cards: Card[]; pick: (id: string | undefined) => void }) {
  const strip = useRef<HTMLDivElement>(null);
  const move = (direction: number) => strip.current?.scrollBy({ left: direction * strip.current.clientWidth });
  const label = `Стадии: ${stages.length}`;
  if (!stages.length) return null;
  return <div>
    <div className="ip-actions">
      <b>{label}</b>
      {stages.length > 1 && <>
        <button aria-label="Предыдущие стадии" onClick={() => move(-1)}>‹</button>
        <button aria-label="Следующие стадии" onClick={() => move(1)}>›</button>
      </>}
    </div>
    <div className="ip-stages" ref={strip} tabIndex={0} role="region" aria-label={label}>
      {stages.map((stage, i) => {
        const first = cards.find((card) => card.stageKey === stage.key);
        return <button key={stage.key} data-state={stage.state} disabled={!first} onClick={() => pick(first?.cardId)}>
          <strong>{stage.state === "done" ? "✓" : i + 1}</strong>
          <span>
            <b>{stage.title}</b>
            <small>{stage.state === "skipped" ? w.skippedStage : stage.parallel > 1 ? stage.parallel + " " + w.parallel : stage.roleTitle}</small>
          </span>
        </button>;
      })}
    </div>
  </div>;
}
export function Board({ back, openRun, stale, commit, liveShot, reload, roleAttempt, reviewFindings, deletion, openProjectDetails, ...controls }: Controls & ProjectDetailsLink & { reload?:()=>void; commit?:PipelinePort["commit"]; liveShot?:PipelinePort["liveShot"]; roleAttempt?:PipelinePort["roleAttempt"]; reviewFindings?: PipelinePort["reviewFindings"]; deletion?:PipelinePort["deletion"]; back: () => void; openRun?: (id: string) => void; stale?: boolean }) {
  const { run, stages, cards } = controls.data;
  const snapshotReadKey = controls.data.receivedAt ?? controls.data.now;
  const introduction = run.pipelineId === INTRODUCTION_PIPELINE;
  const [gantt, view] = usePlace("gantt", false);
  const bar = useRunScroll(!!gantt);
  const place = useContext(CurrentPlace);
  const [chosen, pick] = usePlace("chosen", undefined);
  const req=controls.data.requirements;
  const productQuestion = controls.data.productQuestion;
  useLayoutEffect(() => {
    if (place?.lane !== 8 || place.answer) return;
    const form = bar.current?.parentElement?.querySelector<HTMLElement>("#product-question, #change-product-question");
    form?.focus();
    form?.scrollIntoView?.({ block: "start" });
  }, [productQuestion?.id, run.productChoice, place, bar]);
  const stamp=JSON.stringify([run.runId,req?.status==="available" && req.mode==="snapshot" && run.rev,run.resultHead,req?.status==="available" && [req.revision.fileHash,req.checkedHead,req.resultHead]]);
  const [link,setLink]=useState<{stamp:string;id:string;proof?:RequirementEvidence} | undefined>(
    place?.requirement ? {stamp,id:place.requirement} : undefined);
  const proof=link?.stamp===stamp ? link?.proof : undefined;
  useLayoutEffect(()=>{
    if(place)delete place.requirement;
    if(link && link.stamp!==stamp){setLink(undefined);pick(undefined);}
  },[stamp,link,place,pick]);
  function closeCard(){
    if(place)delete place.answer;
    pick(undefined);
    if(link)setLink({...link,proof:undefined});
  }
  // Сначала снять модальность и запомнить закрытие до перемонтирования панели BB в сплите.
  const pendingThread = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (chosen !== undefined || !pendingThread.current) return;
    const open = pendingThread.current;
    pendingThread.current = null;
    open();
  }, [chosen]);
  const closeForThread = (open: () => void) => {
    pendingThread.current = open;
    pick(undefined);
  };
  const current = cards.find((c) => c.cardId === chosen);
  const attempts = current?.attempts ?? controls.data.attempts?.filter((row) => row.cardId === current?.cardId);
  const ordered = cards.filter((c) => c.state !== "cancelled").sort((a, b) => a.no - b.no);
  const numbers = (ids: string[]) =>
    ids
      .map((id) => cards.find((c) => c.cardId === id))
      .filter(Boolean)
      .map((c) => "№" + c!.no)
      .join(", ");
  const role = (c: Card) => c.holder?.roleTitle || c.label || stages.find((s) => s.key === c.stageKey)?.roleTitle;
  const closed = run.waiting?.reason === "main_thread_closed" ? run.waiting : null;
  const question = closed || run.finishStartedDone || run.finishStartedBlocked !== undefined || run.waiting?.reason === "cards_waiting" ? null : run.waiting;
  const waitCard = ordered.find((c) => c.cardId === question?.cardId);
  return (
    <ForecastBatch version={run.version} ids={run.state==="backlog"?[]:[run.runId]} detail={run.state==="backlog"?undefined:run.runId} cards={cards}>
      <div ref={bar} className="ip-bar">
        <div>
          <button onClick={back}>‹ {w.all}</button> / {run.projectName} / {run.pipelineName} · {w.version} {run.version}
          <h2>{run.title}</h2>
          <RunForecast run={run} now={controls.data.now} full/>
        </div>
        <em data-state={run.state}>{run.state === "backlog" ? w.backlog : run.state === "stopped" ? runStates.stopped : run.stageTitle}</em>
        {run.finishStarted && <span role="status">{finishStartedWords.status}{run.now?.kind === "waiting_owner" && ` · ${runStates.waiting_owner}`}</span>}
        {run.finishStartedDone && <span role="status">{finishStartedWords.done}</span>}
        {run.finishStartedBlocked !== undefined && <span role="status">{finishStartedWords.blocked(run.finishStartedBlocked)}</span>}
        {run.now?.kind === "waiting_slot" && <span>{runStates.waiting_slot}</span>}
        <div className="ip-actions">
          <button aria-pressed={!gantt} onClick={() => view(false)}>
            {chart.board}
          </button>
          <button aria-pressed={gantt} onClick={() => view(true)}>
            {chart.gantt}
          </button>
        </div>
        {run.prompt && <details><summary>{focusWords.prompt}</summary><p style={{whiteSpace:"pre-wrap"}}>{run.prompt}</p></details>}
        {run.mainThread && controls.useThread && (
          <Thread useThread={controls.useThread} id={run.mainThread.threadId} label={w.mainThread} />
        )}
        {closed && <div><strong>{reasons.main_thread_closed}</strong><small>{w.closedThreadHint}</small></div>}
        <Manage {...controls} allowed={closed?.actions} />
        {deletion && (run.state === "done" || run.state === "stopped")
          && <DeleteRequestMenu id={run.runId} port={deletion} done={back} busy={controls.busy || stale === true} />}
      </div>
      <RequirementChoiceForm {...controls} />
      {!introduction && <Requirements key={stamp} data={controls.data} read={commit} liveShot={liveShot} reload={reload} focus={!chosen ? link?.id : undefined}
        pick={(id,c,proof)=>{setLink({id,proof,stamp});pick(c.cardId);}}/>}
      {run.waiting?.reason !== "change_damaged" && <>
        <ChangeInput key={run.runId} controls={controls} />
        <ChangeDecision controls={controls} />
      </>}
      <ChangeHistory data={controls.data} useThread={controls.useThread} send={controls.send} busy={controls.busy} />
      {!gantt && <StageStrip stages={stages} cards={ordered} pick={pick} />}
      <div className="ip-bar">
        <Progress run={run} />
        {run.waiting?.reason === "cards_waiting" && <span data-state="waiting_owner">{reasons.cards_waiting}</span>}
        {run.waiting?.reason !== "change_damaged" && <span>{run.note}</span>}
        <small>{modes[run.permissionMode]}</small>
      </div>
      {run.result && (!run.mergeAfterDecision || run.result === "branch_kept") && (
        <p>
          {run.result === "merged" ? w.merged : w.kept} · {run.branch}
        </p>
      )}
      {run.mergeUnconfirmed && <p role="status">{w.mergeUnconfirmed} · {run.branch}</p>}
      {run.mergeAfterDecision && <p role="status">{w.mergeAfterDecision} · {run.branch}</p>}
      {run.result && run.schemeProposal && <SchemeProposal proposal={run.schemeProposal} />}
      {run.decision && <p>Решение · {CHOICE_LABELS[run.decision.choice]}{run.decision.note ? ` · ${run.decision.note}` : ""}</p>}
      {openRun && <RunLinks links={run.links} open={openRun} />}
      <RunTidy data={controls.data} pick={pick} />
      {controls.data.usage === null && <p>{usageWords.unavailable}</p>}
      {controls.data.usage && <RunUsagePanel usage={controls.data.usage} attempts={controls.data.attempts ?? []}
        stages={stages} cards={cards} useThread={controls.useThread} stale={stale} roleAttempt={roleAttempt} roleReadKey={snapshotReadKey}/>}
      {gantt ? (
        <>
          {question && <WaitingFor {...controls} wait={question} openProjectDetails={openProjectDetails} threadId={waitCard?.holder?.threadRef?.threadId} />}
          <Gantt now={controls.data.now} receivedAt={controls.data.receivedAt} cards={ordered} run={run} open={pick} />
        </>
      ) : (
        <Columns {...(introduction ? { emptyWait: w.introductionEnd } : {})} cards={ordered.filter(c=>!runQuestion(c,question))}
          questions={question ? [<WaitingFor key="run" {...controls} wait={question} openProjectDetails={openProjectDetails} threadId={waitCard?.holder?.threadRef?.threadId} />] : []}
          render={(c) => (
            <article
              className="ip-card"
              key={c.cardId}
              data-pipe-card={c.cardId}
              data-status={JSON.stringify([c.state, c.round, c.holder, c.rev, c.waitingForSlot, c.waitingForMain])}
            >
              <button aria-label={(c.waitingForSlot ? w.waitingForSlot : states[c.state]) + " · " + c.title} onClick={() => pick(c.cardId)}>
                <CardIcon state={c.state} />
                <small data-slot={c.state === "quality" || c.waitingForSlot || c.state === "rework" || undefined}>
                  №{c.no} · {role(c)}
                  {c.waitingForSlot ? " · " + w.waitingForSlot : (
                    <em data-state={c.state}>{c.state === "accepted" ? "✓" : states[c.state]}{c.state === "rework" && " · " + w.round + " " + c.round}</em>
                  )}
                </small>
                <b>{c.title}</b><CardForecast runId={run.runId} rev={run.rev} card={c}/>
                {c.heldForFinishStarted && <small data-slot>{finishStartedWords.held}</small>}
                {c.waitingForMain && <small data-slot>{w.waitingForMain(c.waitingForMain)}</small>}
                {c.state !== "accepted" && (
                  <small>
                    {c.after.length && c.state === "new" ? w.after + " " + numbers(c.after) : w.round + " " + c.round} ·{" "}
                    {stages.find((s) => s.key === c.stageKey)?.title}
                  </small>
                )}
              </button>
              {c.heldBy && <ProviderLimit provider={c.heldBy}/>}
              {c.waiting && current !== c && <CardWait card={c} controls={controls} />}
            </article>
          )} />
      )}
      {current && (
        <Decision title={current.title} onClose={closeCard}>
          <RequirementLinks req={req} id={current.cardId} open={id=>{setLink({id,stamp});pick(undefined);}}/>
          <p>
            {role(current)}{current.waitingForSlot && " · " + w.waitingForSlot} · {w.round} {current.round} · {w.returns} {current.returns.used} {w.of} {current.returns.limit}
          </p>
          {current.heldForFinishStarted && <p>{finishStartedWords.held}</p>}
          {current.waitingForMain && <p>{w.waitingForMain(current.waitingForMain)}</p>}
          {attempts && <CardUsage total={current.usage} attempts={attempts} useThread={controls.useThread} stale={stale}
            onOpenThread={closeForThread} roleAttempt={roleAttempt} roleReadKey={snapshotReadKey}/>}
          {attempts === undefined && controls.useThread && current.threadHistory?.map((id, i, threads) => (
            <Thread key={id} useThread={controls.useThread!} id={id} label={threads.length === 1 ? w.thread : `${w.thread} №${i + 1}`}
              onOpen={closeForThread} />
          ))}
          <p>{current.what}</p>
          {reviewFindings && <CardReviewFindings key={current.cardId} read={reviewFindings} runId={run.runId} cardId={current.cardId} revision={`${snapshotReadKey}:${run.rev}:${current.rev}`}/>}
          <CardForecast full runId={run.runId} rev={run.rev} card={current}/>
          <CardWait card={current} controls={controls} focus={place?.answer === current.cardId}
            onOpen={closeForThread}/>
          {current.waiting && controls.error && <p role="alert">{controls.error}</p>}
          {current.after.length > 0 && (
            <p>
              {w.after} {numbers(current.after)}
            </p>
          )}
          {current.blocks.length > 0 && (
            <p>
              {w.blocks} {numbers(current.blocks)}
            </p>
          )}
          {current.modelOverride && <p>Модель вне версии заявки · {current.modelOverride.modelId}</p>}
          {current.schemeNotice && <p role="status">{focusWords.schemeNotChecked} · {current.schemeNotice}</p>}
          {current.schemeUnchecked && <p role="status">{current.schemeUnchecked}</p>}
          {current.steps.map((s, i) => (
            <section key={i} tabIndex={-1} ref={node=>{
              if(node && matches(s,proof) && !node.dataset.visited){
                node.dataset.visited="true";
                queueMicrotask(()=>{
                  if(!node.isConnected)return;
                  const target=node.querySelector<HTMLElement>(".ip-command[open] summary") ?? node;
                  target.focus();
                  target.scrollIntoView?.({block:"center"});
                });
              }
            }}>
              <b>
                {w.round} {s.round} · {steps[s.kind]}{s.kind !== "quality" && " · " + steps[s.state]}
              </b>
              {s.kind === "quality" ? <QualityReport step={s}/> : <p>{s.text}</p>}
              {s.previousFailures && <PreviousCheckFailures names={s.previousFailures}/>}
              {s.commands?.map((check, j) => (
                <CommandOutput key={j} check={check}
                  selected={!!matches(s,proof) && proof?.kind==="command" && proof.criterionId===check.criterionId}/>
              ))}
            </section>
          ))}
          <div data-part="actions">
            <button data-part="cancel" onClick={closeCard}>
              {w.close}
            </button>
          </div>
        </Decision>
      )}
    </ForecastBatch>
  );
}

function CardWait({ card, controls, focus, onOpen }: { card: Card; controls: Controls; focus?: boolean; onOpen?: (open: () => void) => void }) {
  const { data: { run }, useThread, busy, send } = controls;
  const threadId = card.holder?.threadRef?.threadId;
  const allowed = card.waiting?.actions.filter(action => action === "stop");
  return <QuestionAnswer card={card} runId={run.runId} runState={run.state} busy={busy} send={send} focus={focus}
    useThread={useThread} onOpenThread={onOpen} showThreadWithoutQuestion={!!onOpen} actions={!!allowed?.length && <Manage {...controls} card={card} allowed={allowed} threadId={threadId}/>}/>;

}

function RunLinks({ links, open }: { links: Controls["data"]["run"]["links"]; open: (id: string) => void }) {
  return <div className="ip-actions">
    {links?.parentRunId && <button onClick={() => open(links.parentRunId!)}>Открыть обсуждение</button>}
    {links?.childRunId && <button onClick={() => open(links.childRunId!)}>Открыть разработку</button>}
  </div>;
}
