import { useLayoutEffect, useRef, useState } from "react";
import type { RequirementEvidence, RequirementRow, RunRequirements } from "../../core/domain/requirement-proof.ts";
import { now, reasons, states, steps } from "../i18n/ru/pipeline.ts";
import type { Card, PipelinePort, ProofCommit, Snapshot } from "./port.ts";
import { readWithin } from "./live.ts";
import { LiveEvidence } from "./live-evidence.tsx";

const labels = {failed:"Не сделано", unchecked:"Не проверено", fulfilled:"Выполнено"};
const order = {failed:0, unchecked:1, fulfilled:2};
const uncheckedLive = (row: RequirementRow) => row.state === "unchecked" && (row.level === "запуск" || row.level === "окно");
const orderOf = (row: RequirementRow) => uncheckedLive(row) ? -1 : order[row.state];
const why = {
  work_pending:"Работа продолжается", waiting_owner:"Ждёт решения", host_unavailable:"Не смог запуститься тест",
  proof_missing:"Нет подтверждения", facts_unavailable:"Нет сведений", candidate_failed:"Проверка выявила ошибку",
  negative_verdict:"Проверка выявила ошибку", work_stopped:"Работа остановлена", command_passed:"Общая проверка пройдена",
  manual_passed:"Проверено вручную", not_checked_on_candidate:"Нет проверки на общей версии",
};
type Step = Card["steps"][number];
type ReadCommit = PipelinePort["commit"];
type PickProof = (id:string, card:Card, proof?:RequirementEvidence)=>void;

export function matches(step:Step, proof?:RequirementEvidence) {
  if(proof?.kind==="verdict")return step.verifyTaskId===proof.verifyTaskId && step.attemptId===proof.attemptId;
  return proof?.kind==="command" && step.taskId===proof.taskId && step.round===proof.round && step.step===proof.step
    && step.checkRunId===proof.checkRunId && step.commands?.some(c=>c.criterionId===proof.criterionId);
}

function Commit({runId,proof,read}:{runId:string;proof:Pick<RequirementEvidence,"sha"|"proofKey">;read:ReadCommit}) {
  const [value,set]=useState<ProofCommit|null|"loading">();
  const sha=proof.sha;
  if(!sha)return null;
  async function show(){
    set("loading");
    try {
      const result=read && await readWithin(read(runId,proof.proofKey));
      set(result && result.sha===sha ? result : null);
    } catch {set(null);}
  }
  return <>
    <button data-proof={proof.proofKey} title={sha} disabled={value==="loading"}
      onClick={()=>value ? set(undefined) : void show()}>{sha.slice(0,8)}</button>
    {value!==undefined && <div role="status" style={{flexBasis:"100%"}}>
      <code>{sha}</code>
      {value==="loading" ? " · Загрузка…" : !value ? " · Коммит недоступен" : <>
        <p>{value.subject}</p>
        <small>{value.parent ? "Родитель · "+value.parent : "Первый коммит"}</small>
        {value.files.map((file,i)=><div key={i}><code>{file}</code></div>)}
        {value.truncated && <small>Показаны первые {value.files.length} файлов</small>}
      </>}
    </div>}
  </>;
}

export function RequirementLinks({req,id,open}:{req?:RunRequirements;id:string;open:(id:string)=>void}){
  if(req?.status!=="available")return null;
  const rows=req.rows.filter(r=>r.cardIds.includes(id));
  return rows.length ? <div className="ip-actions">Требования
    {rows.map(r=><button key={r.id} title={r.title} onClick={()=>open(r.id)}>{r.id}</button>)}
  </div> : null;
}

function evidenceLink(row:RequirementRow,proof:RequirementEvidence,cards:Card[],pick:PickProof){
  if(proof.kind==="whole_check")return <div>Общая проверка · <code>{proof.command}</code>
    <div>{proof.timedOut ? "Время истекло" : proof.exitCode===null ? "Не смог запуститься тест" : "Код выхода "+proof.exitCode}</div>
  </div>;
  for(const card of cards){
    if(!row.cardIds.includes(card.cardId))continue;
    const step=card.steps.find(s=>matches(s,proof));
    if(step)return <button onClick={()=>pick(row.id,card,proof)}>№{card.no} · {steps[step.kind]} · круг {step.round}</button>;
  }
  return <small>Нет сведений о шаге</small>;
}

function currentStep(card:Card, cards:Card[]){
  const waiting=card.waiting;
  const blocked=cards.filter(c=>card.after.includes(c.cardId) && c.state!=="accepted");
  const next=waiting ? reasons[waiting.reason] : card.waitingForSlot ? "Ждёт места в BB" :
    card.heldBy ? "Лимит "+card.heldBy : blocked.length ? "после "+blocked.map(c=>"№"+c.no).join(", ") :
    card.state==="review" || card.state==="test" ? "получить вердикт" :
    card.state==="commands" || card.state==="quality" ? "получить результат проверки" :
    card.state==="work" || card.state==="rework" ? "сдать работу" : null;
  return ["№"+card.no,card.holder?.roleTitle,states[card.state],next && "следующий шаг — "+next].filter(Boolean).join(" · ");
}

export function Requirements({data,pick,read,liveShot,focus,reload}:{reload?:()=>void;data:Snapshot;pick:PickProof;read:ReadCommit;liveShot?:PipelinePort["liveShot"];focus?:string}){
  const root=useRef<HTMLDivElement>(null);
  const {requirements:req,run,cards}=data;
  useLayoutEffect(()=>{
    if(!focus)return;
    const row=Array.from(root.current?.querySelectorAll<HTMLDetailsElement>("[data-requirement]") ?? [])
      .find(el=>el.dataset.requirement===focus);
    if(row){row.open=true;row.querySelector("summary")?.focus();}
  },[focus,req?.status]);
  if(!req)return null;
  if(req.status==="legacy"){
    const checked=cards.filter(c=>c.kind==="work" && c.steps.some(s=>s.kind!=="author"));
    return <details><summary>Связи с требованиями не записывались · Рабочих карточек с проверками · {checked.length}</summary>
      {checked.map(c=><button key={c.cardId} onClick={()=>pick("",c)}>№{c.no} · {c.title}</button>)}
    </details>;
  }
  if(req.status==="unavailable")return <div className="ip-actions">
    <span role="status">Не удалось прочитать результаты проверки требований. Для приёмки нужен сохранённый итог.</span>
    {reload && <button onClick={reload}>Перечитать</button>}
  </div>;
  if(req.status!=="available")return <small>Требования готовятся</small>;
  const {fulfilled,unchecked,failed}=req.counts;
  return <div ref={root} style={{minWidth:0,display:"grid",gap:5,overflowWrap:"anywhere",lineHeight:1.55}}>
    <b>Выполнено {fulfilled} · Не проверено {unchecked} · Не сделано {failed}</b>
    <div className="ip-actions">
      {req.mode==="live" && <small>{now[run.now.kind]}{run.waiting && " · "+reasons[run.waiting.reason]}</small>}
      {req.mode==="snapshot" && req.resultHead && <><small>Итог</small><Commit runId={run.runId} proof={{sha:req.resultHead,proofKey:"summary:result"}} read={read}/></>}
      {req.mode==="snapshot" && req.checkedHead && <><small>Проверена сборка</small><Commit runId={run.runId} proof={{sha:req.checkedHead,proofKey:"summary:checked"}} read={read}/></>}
    </div>
    {[...req.rows].sort((a,b)=>orderOf(a)-orderOf(b)).map(row=>{
      const active=cards.find(c=>c.cardId===row.focusCardId);
      return <details key={row.id} data-requirement={row.id}>
        <summary style={{whiteSpace:"normal",maxWidth:"100%",paddingBlock:4}}>
          <strong>{row.id} · {uncheckedLive(row) ? "Не проверено вживую" : labels[row.state]}</strong> {row.level && <span style={{color:"var(--muted-foreground)"}}>· {row.level} </span>}— {row.title}
          {row.state!=="fulfilled" && <span> · {row.reasonText ?? why[row.reason]}{!row.live && row.observation && " · "+row.observation}</span>}
          {active && <span> · {currentStep(active,cards)}</span>}
        </summary>
        <div style={{padding:"4px 12px 10px",borderLeft:"2px solid var(--border)"}}>
          {row.check && <p>Проверка — {row.check}</p>}
          {row.expected && <p>Ожидалось — {row.expected}</p>}
          {row.live ? <LiveEvidence row={row.live} runId={run.runId} read={liveShot} /> : row.state==="fulfilled" && <p>{row.observation ?? row.reasonText ?? why[row.reason]}</p>}
          <div className="ip-actions">{cards.filter(c=>row.cardIds.includes(c.cardId)).map(c=>
            <button key={c.cardId} onClick={()=>pick(row.id,c)}>№{c.no} · {c.title}</button>)}</div>
          {row.evidence.map(e=><div className="ip-actions" key={e.proofKey+":"+e.sha}>
            {evidenceLink(row,e,cards,pick)}
            {req.mode==="snapshot" && <Commit runId={run.runId} proof={e} read={read}/>}
          </div>)}
        </div>
      </details>;
    })}
  </div>;
}
