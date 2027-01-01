import { CardForecast } from "./forecast.tsx";
import { QuestionAnswer } from "./question-answer.tsx";
import { boardStage } from "./card-stage.ts";
import { PauseIcon } from "./pause-band.tsx";
import { ProviderLimit } from "./provider-limit.tsx";
import { useState, type CSSProperties, type ReactNode, type DragEventHandler } from "react";
import { CardIcon, AreaIcon } from "./card-icon.tsx";
import { Inspector, CardDescription } from "./inspector.tsx";
import type { ProjectView, ProjectCard, PipelinePort } from "./port.ts";
import type { UseExecutorThread } from "../right-pane/ports.ts";
import { finishStartedWords, focusWords as t, words as w, cardReason, reasons, lanes, states } from "../i18n/ru/pipeline.ts";
import { projectQuestion } from "./question-source.ts";

const tracks = ["work","commands","review","test","merging"] as const;
export const mark = (c:ProjectCard) => ({"data-paused":c.runState==="paused" && c.state!=="accepted","data-run":c.runId,"data-pipe-card":c.cardId,"data-status":JSON.stringify([c.state,c.round,c.holder,c.rev,c.waitingForSlot,c.waitingForMain])});
function Count({n}:{n:number}) {return <span key={n} className="if-count">{n}</span>;}
export function Focus({pauses,covered,allProjects,group,busy,resume,data,inspect,active,select,open,backlog,add,port,useThread,drop,over}:{
  pauses:ReactNode;covered:Map<string,string>;allProjects:boolean;group?:boolean; busy:boolean; resume:(c:ProjectCard)=>void;
  data:ProjectView;inspect:boolean;active?:string;select:(id:string,inspect?:boolean)=>void;
  open:(id:string,card?:string,question?:boolean,requirement?:string)=>void;backlog:ReactNode;add:ReactNode;port:PipelinePort;
  useThread?:UseExecutorThread;drop:DragEventHandler;over:DragEventHandler;
}) {
  const [expanded,expand]=useState<string>();
  const [question,openQuestion]=useState<Pick<ProjectCard, "runId" | "cardId">>();
  const [focus,requestFocus]=useState(0);
  const [trigger,setTrigger]=useState<HTMLButtonElement>();
  const [more,show]=useState(false);
  const [fold,collapse]=useState<number[]>([]);
  const items = (key:string)=>data.cards.filter(c=>boardStage(c)===key);
  const queue=items("new"),done=items("accepted").sort((a,b)=>(b.endedAt??0)-(a.endedAt??0)||b.no-a.no),waiting=items("waiting_owner");
  const order=[...tracks.flatMap(items),...queue,...done,...waiting];
  const current=order.find(c=>c.cardId===active);
  const proceed=(c:ProjectCard)=><button disabled={busy} onClick={()=>resume(c)}>{w.resume}</button>;
  const title=(c:{projectName:string},name:string)=>allProjects ? c.projectName+" · "+name : name;
  const choose=(c:ProjectCard)=>inspect ? select(c.cardId) : open(c.runId,c.cardId);
  const questions=[
    ...data.questions.map(q=>({
      key:"run:"+q.runId+":"+q.waiting.reason+":"+(q.waiting.params?.productChoice ?? ""),cardId:covered.get(q.runId),
      title:title(q,q.runTitle),reason:q.waiting.params?.productChoice === 1 ? "Нужен ваш выбор"
        : projectQuestion(q.waiting) ?? (q.waiting.reason==="result_ready"?t.ready:reasons[q.waiting.reason]),
      action:q.waiting.reason==="result_ready"?w.result:w.open,go:()=>open(q.runId,undefined,true)})),
    ...waiting.filter(c=>c.waiting && c.waiting.params?.productChoice !== 1).map(c=>({key:"card:"+c.cardId,cardId:c.cardId,title:title(c,c.title),
      reason:cardReason(c.waiting!.reason,c.waiting!.params),action:w.answer,go:(button:HTMLButtonElement)=>{
        setTrigger(button); requestFocus(n=>n+1);
        if(inspect) select(c.cardId); else openQuestion({runId:c.runId,cardId:c.cardId});
      }}))
  ];
  const expandedQuestion = data.cards.find(card => card.runId === question?.runId && card.cardId === question?.cardId);
  function closeQuestion() {
    if (inspect) select("",false);
    else openQuestion(undefined);
    trigger?.focus();
  }
  function limits(c:ProjectCard) {
    return <>
      {c.heldForFinishStarted && <small>{finishStartedWords.held}</small>}
      {c.waitingForSlot && <small>{w.waitingForSlot}</small>}
      {c.waitingForMain && <small>{w.waitingForMain(c.waitingForMain)}</small>}
      {c.heldBy && <ProviderLimit provider={c.heldBy}/>}
    </>;
  }
  function compact(cards:ProjectCard[]) {
    return <div className="if-rows" style={{"--items":cards.length} as CSSProperties}>{cards.map(c=><button {...mark(c)} key={c.cardId}
      aria-pressed={inspect && current===c} title={c.runTitle+" · "+c.title} onClick={()=>choose(c)}>
      {c.state==="accepted"?<CardIcon state="accepted"/>:c.runState==="paused"?<PauseIcon/>:<AreaIcon label={c.label}/>}<span>{group ? title(c,c.title) : c.title}{limits(c)}<CardForecast card={c} rev={c.runRev} runId={c.runId}/></span>
    </button>)}</div>;
  }
  function section(i:number,n:number,content:ReactNode) {
    return <section className="if-bin" data-column={i} onDragOver={i===1?over:undefined} onDrop={i===1?drop:undefined}>
      <div className="if-head">
        <button aria-expanded={!fold.includes(i)} onClick={()=>collapse(fold.includes(i)?fold.filter(k=>k!==i):[...fold,i])}>
          <CardIcon state={i===7?"accepted":i===1?"queue":"idea"}/>{lanes[i]} <Count n={n}/> <CardIcon state="chevron"/>
        </button>
        {!i && add}
      </div>
      {!fold.includes(i) && content}
    </section>;
  }
  return <div className="if-work" tabIndex={-1} data-inspect={inspect}
    onKeyDown={e=>{
      if(!inspect || !current || !["ArrowUp","ArrowDown"].includes(e.key) ||
        (e.target as HTMLElement).closest("input,textarea,select,dialog,summary")) return;
      e.preventDefault();
      const next=order[order.indexOf(current)+(e.key==="ArrowUp"?-1:1)];
      if (next) {
        select(next.cardId);
        const area=e.currentTarget;
        queueMicrotask(()=>{
          const card=Array.from(area.querySelectorAll<HTMLElement>("[data-pipe-card]"))
            .find(el=>el.dataset.pipeCard===next.cardId);
          const target=card?.matches("button") ? card : card?.querySelector("button");
          (target ?? area.querySelector<HTMLElement>(".if-detail"))?.focus({preventScroll:true});
          card?.scrollIntoView?.({block:"nearest",inline:"nearest"});
        });
      }
    }}>
    <div className="if-main">
      <div className="if-band" data-open={!!questions.length}><div>
        {questions.map((q,i)=><div className="if-banner" key={q.key} hidden={i>0 && !more}
          onFocus={()=>{if(i>0)show(true);}}>
          {!i && <button aria-expanded={more} disabled={questions.length<2} onClick={()=>show(!more)}>
            <CardIcon state="waiting_owner"/>{lanes[8]} <Count n={questions.length}/>{questions.length>1 && <CardIcon state="chevron"/>}
          </button>}
          <b>{q.title}</b><span>·　{q.reason}</span><button data-answer-for={q.cardId} onClick={event=>q.go(event.currentTarget)}>{q.action} <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 19L19 5M6 5H19V18" fill="none" stroke="currentColor" strokeWidth="2"/></svg></button>
        </div>)}
      </div></div>
      <ExpandedQuestion card={inspect ? undefined : expandedQuestion} useThread={useThread} focus={focus} close={closeQuestion}/>
      {pauses}
      <div className="if-flow">
        {tracks.map((key,i)=><section className="if-track" data-column={i+2} key={key}>
          <h3 tabIndex={-1}><CardIcon state={key}/>{lanes[i+2]} <Count n={items(key).length}/><i/></h3>
          {items(key).map(c=><article key={c.cardId} {...mark(c)} className="if-card" data-selected={inspect && current===c}>
            <button aria-expanded={inspect?current===c:expanded===c.cardId} onClick={()=>inspect ? select(c.cardId) : expand(expanded===c.cardId?undefined:c.cardId)}>
              <small><AreaIcon label={c.label}/>{c.label || c.holder?.roleTitle || c.runTitle}</small>
              <b>{c.title}</b><CardForecast card={c} rev={c.runRev} runId={c.runId}/>{group && <small>{c.projectName}</small>}{c.state==="quality" && <em>{states.quality}</em>}{limits(c)}
              {c.state==="rework" && <em data-state="rework">{states.rework} · {w.round} {c.round}</em>}
            </button>
            {c.runState==="paused" && <PauseIcon/>}
            <details onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))e.currentTarget.open=false;}}
              onKeyDown={e=>{if(e.key==="Escape"){e.currentTarget.open=false;e.currentTarget.querySelector("summary")?.focus();}}}>
              <summary aria-label={t.more}>•••</summary><div>
              <button onClick={e=>{e.currentTarget.closest("details")!.open=false;select(c.cardId,true);}}>{t.inspect}</button>
              <button onClick={()=>open(c.runId,c.cardId)}>{w.open}</button>
            </div></details>
            {!inspect && expanded===c.cardId && <div className="if-expand">
              <small>{c.runTitle} · №{c.no} · {w.round} {c.round}</small>
              <CardDescription item={c} port={port}/><button onClick={()=>open(c.runId,c.cardId)}>{w.details}</button>
            </div>}
          </article>)}
        </section>)}
      </div>
      <div className="if-bottom">
        {section(0,data.ideas.length,backlog)}
        {section(1,queue.length,compact(queue))}
        {section(7,data.doneTotal ?? done.length,compact(done))}
      </div>

    </div>
    {inspect && !current && <aside className="if-detail" tabIndex={0}>{t.chooseCard}</aside>}
    {inspect && current && <Inspector resume={current.runState==="paused" && current.state!=="accepted" && proceed(current)} key={current.cardId} item={current} port={port} useThread={useThread}
      focus={trigger?.dataset.answerFor===current.cardId?focus:undefined} close={closeQuestion}
      open={id=>open(current.runId,id ? undefined : current.cardId,false,id)}/>}
  </div>;
}


function ExpandedQuestion({ card, useThread, focus, close }: {
  card?: ProjectCard; useThread?: UseExecutorThread; focus: number; close: () => void;
}) {
  if (!card) return null;
  return <article className="if-card">
    <div className="if-expand">
      <h3>{card.title}</h3>
      <QuestionAnswer card={card} runId={card.runId} runState={card.runState} focus={focus} close={close}
        useThread={useThread}/>
      <button onClick={close}>{w.close}</button>
    </div>
  </article>;
}
