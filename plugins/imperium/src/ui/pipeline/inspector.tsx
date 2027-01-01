import { RequirementLinks } from "./requirements.tsx";
import { CardForecast } from "./forecast.tsx";
import { QuestionAnswer } from "./question-answer.tsx";
import { QualityReport } from "./quality-report.tsx";
import { CommandOutput, PreviousCheckFailures } from "./command-output.tsx";
import { useEffect, useState, type ReactNode } from "react";
import type { ProjectCard, PipelinePort, Card, Snapshot } from "./port.ts";
import { readWithin } from "./live.ts";
import { Thread } from "./manage-menu.tsx";
import { CardUsage } from "./usage.tsx";
import { CardReviewFindings } from "./review-findings.tsx";
import type { UseExecutorThread } from "../right-pane/ports.ts";
import { finishStartedWords, focusWords as t, words as w, states, steps } from "../i18n/ru/pipeline.ts";

export function Inspector({item,port,useThread,open,resume,focus,close}:{
  resume?:ReactNode;focus?:number;close?:()=>void;item:ProjectCard;port:PipelinePort;useThread?:UseExecutorThread;open:(requirement?:string)=>void;
}) {
  const {card,retry,stale,requirements}=useCard(item,port);
  return <aside className="if-detail" tabIndex={0}>
    <small>{item.projectName} · {item.runTitle} · №{item.no}</small>
    <h3>{item.title}</h3>
    {item.heldForFinishStarted && <small>{finishStartedWords.held}</small>}
    <em data-state={item.state}>{states[item.state]} · {w.round} {item.round}{resume && " · "+w.pause}</em>
    <RequirementLinks req={requirements} id={item.cardId} open={open}/>
    <CardForecast full card={item} rev={item.runRev} runId={item.runId}/>
    <QuestionAnswer card={item} runId={item.runId} runState={item.runState} focus={focus} close={close}
      showThreadWithoutQuestion useThread={useThread}/>
    <h4>{t.task}</h4>
    <p>{card?.what || item.title}</p>
    {card && port.reviewFindings && <CardReviewFindings key={item.cardId} read={port.reviewFindings}
      runId={item.runId} cardId={item.cardId} revision={`${item.runSeq}:${item.rev}`}/>}
    {card?.scopeNotice && <details><summary>{t.scopeNotice}</summary><p style={{whiteSpace:"pre-wrap"}}>{card.scopeNotice}</p></details>}
    {card?.schemeNotice && <p role="status">{t.schemeNotChecked} · {card.schemeNotice}</p>}
    {card?.schemeUnchecked && <p role="status">{card.schemeUnchecked}</p>}
    <CardExecutor holder={card?.holder ?? item.holder}/>
    {card?.attempts && <CardUsage total={card.usage} attempts={card.attempts} useThread={useThread} stale={stale}
      roleAttempt={port.roleAttempt} roleReadKey={item.runSeq}/>}
    {card?.attempts === undefined && useThread && card?.threadHistory?.map((id, i) =>
      <Thread key={id} useThread={useThread} id={id} label={`${w.thread} №${i + 1}`}/>)}
    <div className="ip-actions">
      <button onClick={()=>open()}>{w.open}</button>
      {resume}
    </div>
    {(card===null || stale) && <p role="alert">{w.failed} <button onClick={()=>retry(n=>n+1)}>{w.retry}</button></p>}
    {card===undefined ? <p>{w.loading}</p> : card?.steps.map((s,i)=><section key={i}>
        <b>{w.round} {s.round} · {steps[s.kind]}</b>
        {s.kind === "quality" ? <QualityReport step={s}/> : <><small>{steps[s.state]}</small><p style={{whiteSpace:"pre-wrap"}}>{s.text}</p></>}
        {s.previousFailures && <PreviousCheckFailures names={s.previousFailures}/>}
        {s.commands?.map((check,j)=><CommandOutput key={j} check={check}/>)}
      </section>)}
  </aside>;
}


function CardExecutor({holder}: {holder: Card["holder"]}) {
  if (!holder?.model) return null;
  return <p>{[holder.roleTitle, holder.model.providerId, holder.model.modelId].filter(Boolean).join(" · ")}</p>;
}

function useCard(item:ProjectCard,port:PipelinePort) {
  const [detail,set] = useState<{ runId: string; cardId: string; card: Card | null; stale: boolean; requirements?: Snapshot["requirements"] }>();
  const [attempt,retry] = useState(0);
  const own = detail?.runId === item.runId && detail.cardId === item.cardId ? detail : undefined;
  useEffect(()=>{
    const controller = new AbortController();
    const {signal} = controller;
    const {runId,cardId} = item;
    readWithin(port.run(runId),signal).then(snapshot=>{
      if (signal.aborted) return;
      const card = snapshot.cards.find(c=>c.cardId===cardId) ?? null;
      const attempts = card?.attempts ?? snapshot.attempts?.filter(row=>row.cardId===cardId);
      set({runId,cardId,requirements:snapshot.requirements,card: card && attempts !== undefined ? {...card,attempts} : card,stale:false});
    }).catch((error: unknown)=>{
      const absent = error instanceof Error && error.message === "not_found";
      if (!signal.aborted) set(old=>({
        runId,cardId,requirements: old?.runId===runId ? old.requirements : undefined,card: !absent && old?.runId===runId && old.cardId===cardId ? old.card : null,stale:!absent,
      }));
    });
    return ()=>controller.abort();
  },[port,item.runId,item.cardId,item.rev,item.state,item.round,item.runSeq,attempt]);
  return {card:own?.card,requirements:own?.requirements,retry,stale:own?.stale};
}

export function CardDescription({item,port}:{item:ProjectCard;port:PipelinePort}) {
  const {card,retry}=useCard(item,port);
  if(card===null)return <p role="alert">{w.failed} <button onClick={()=>retry(n=>n+1)}>{w.retry}</button></p>;
  return <p>{card ? card.what || card.title : w.loading}</p>;
}
