import { ForecastBatch } from "./forecast-feed.tsx";
import { CardForecast } from "./forecast.tsx";
import { FirstProject } from "./header-slot.tsx";
import { useDepth } from "./depth.ts";
import { PauseBand, PauseIcon, pausedRuns, type Paused } from "./pause-band.tsx";
import { ProviderLimit } from "./provider-limit.tsx";
import { projectQuestion, runQuestion } from "./question-source.ts";
import { Focus, mark } from "./focus.tsx";
import { modes, storedMode, Search, Picker, type Mode } from "./view-tools.tsx";
import { finishStartedWords, focusWords as t } from "../i18n/ru/pipeline.ts";
import { MovingColumns } from "./motion.ts";
import { StartField } from "./start-field.tsx";
import type { UseExecutorThread } from "../right-pane/ports.ts";
import type { PipelinePort } from "./port.ts";
import type { DragEvent, ReactNode } from "react";
import { useContext, useRef, useState, useEffect } from "react";
import { words as w, cardReason, reasons, states, groupWords } from "../i18n/ru/pipeline.ts";
import { ProjectMapTabs } from "../projects/project-map.tsx";
import type { ProjectsPort } from "../ports.ts";
import { AreaIcon, CardIcon } from "./card-icon.tsx";
import { Columns } from "./columns.tsx";
import { AddIdea, EditIdea, useReviewIdeas, type Actions } from "./ideas.tsx";
import { usePlace } from "./place.ts";
import type { ProjectView, Idea, PipelineRow, ProjectGroup } from "./port.ts";

type Props = Actions & {
  resume:(id:string)=>Promise<unknown>;
  port: PipelinePort; useThread?: UseExecutorThread;
  project: string | null; projects?: ProjectsPort; data: ProjectView; pipes: PipelineRow[];
  open: (id:string, card?:string, question?:boolean,requirement?:string)=>void; list:()=>void; create:()=>void; catalogFailed:boolean;
  newProject?: ReactNode;
  addExisting?: ReactNode;
  group?: ProjectGroup;
  all?: () => void;
};
export function ProjectBoard(props: Props) {
  const { group, project, projects } = props;
  if (group !== undefined || project === null || projects?.map === undefined) return <ProjectWorkBoard {...props}/>;
  return <ProjectMapTabs key={project} projectId={project} port={projects} activity={props.port}><ProjectWorkBoard {...props}/></ProjectMapTabs>;
}

function ProjectWorkBoard(props: Props) {
  const { data, busy, project, group, all, open, send } = props;
  const [selected, choose] = usePlace("filter", "");
  const [editing, edit] = useState<Idea>();
  const launches = useRef(new Map<string,DOMRect>());
  const drag = useRef<Idea | null>(null);
  const origin = (r:{projectName:string;runTitle:string}) => project ? r.runTitle : r.projectName + " · " + r.runTitle;
  const runs = new Map([...data.cards,...data.questions].map(r=>[r.runId,origin(r)]));
  const paused=pausedRuns(data);
  for(const r of paused)runs.set(r.runId,origin(r));
  const filter = selected && runs.has(selected) ? selected : "";
  const [mode,change] = useState(storedMode);
  const [active,pick] = useState<string>();
  const [query,search] = useState("");

  const [area,narrow] = useState("");
  const [dropped,dropIdea] = useState<string>();
  function switchTo(value:Mode) {
    change(value);
    try { localStorage.setItem("imperium.board.mode",value); } catch { /* Хранилище недоступно, выбор действует в текущем окне. */ }
  }
  const found=(text:string)=>text.toLowerCase().includes(query.trim().toLowerCase());
  const matches = (r:{runId:string}) => !filter || filter === r.runId;
  const cards=data.cards.filter(c=>matches(c) && (!area || c.label===area) && found([c.title,c.label,c.runTitle,c.projectName].join(" ")));
  const byRun=new Map(data.questions.map(q=>[q.runId,q.waiting]));
  const covered=new Map(cards.filter(c=>runQuestion(c,byRun.get(c.runId))).map(c=>[c.runId,c.cardId]));
  const questions=data.questions.filter(q=>q.waiting.reason!=="main_thread_closed" && matches(q) && (found(origin(q)) || covered.has(q.runId)));
  const resume=(c:Paused)=>c.runRev===undefined ? props.resume(c.runId) : send({
    name:"pipeline.run.resume",scope:{campaign:c.runId},expectedRev:c.runRev,payload:{}
  });
  const pauses=<PauseBand items={paused.filter(matches)} busy={busy} resume={resume}
    allProjects={!project}/>;
  const separate=cards.filter(c=>!runQuestion(c,byRun.get(c.runId)));
  const several = new Set(cards.map(c=>c.runId)).size > 1;
  const filtered=!!(filter || area || query.trim());
  const doneTotal=filtered ? cards.filter(c=>c.state==="accepted").length : data.doneTotal;
  const reviewIdeas = useReviewIdeas(data.ideas.filter(i=>found(i.title+" "+i.projectName)), busy, send, props.error);
  const { ideas } = reviewIdeas;
  const over=(e:DragEvent)=>{if(drag.current && !busy)e.preventDefault();};
  function drop(e:DragEvent) {
    const idea=drag.current;
    drag.current=null;
    if(!idea || busy || e.dataTransfer.getData("application/x-imperium-run")!==idea.runId) return;
    e.preventDefault();
    if(data.ideas.some(i=>i.runId===idea.runId && i.rev===idea.rev)) dropIdea(idea.runId);
  }
  const noProjects=group?.projectIds.length===0;
  const add=noProjects ? null : <>{reviewIdeas.filters}<AddIdea {...props} projectIds={group?.projectIds}/></>;
  const backlog=ideas.map(i=><article key={i.runId} className="ip-idea" draggable={!busy && dropped!==i.runId}
    onDragStart={e=>{
      if (e.currentTarget.querySelector(".if-prompt") || (e.target as HTMLElement).closest("textarea,input")) return e.preventDefault();
      drag.current=i;
      e.dataTransfer.setData("application/x-imperium-run",i.runId);
      e.dataTransfer.effectAllowed="move";
    }} onDragEnd={()=>{drag.current=null;}}>
    {reviewIdeas.checkbox(i)}
    <button onClick={()=>edit(i)} title={w.editIdea}><CardIcon state="idea"/> <b>{i.title}</b></button>
    <small>{i.projectName}{i.source==="chat" && " · "+w.fromChat}{i.source==="cli" && " · "+w.fromCli}{i.source==="review" && " · "+w.fromReview}</small>
    {i.review && <button type="button" onClick={()=>open(i.review!.runId,i.review!.cardId)}>{w.reviewCard}</button>}
    <StartField item={i} busy={busy} send={send} useThread={props.useThread} expanded={dropped===i.runId} onClose={()=>dropIdea(undefined)}
      onStarted={rect=>launches.current.set(i.runId,rect)}/>
  </article>);
  const originName=(data.cards[0] ?? data.ideas[0] ?? data.questions[0] ?? paused[0])?.projectName;
  const [emptyName,setName]=useState<string>();
  useEffect(()=>{
    let current=true;
    setName(undefined);
    if(project && !originName) props.projects?.list().then(snapshot=>{
      if(current)setName(snapshot.projects.find(p=>p.projectId===project)?.name);
    }).catch(()=>{if(current)setName(w.project);});
    return ()=>{current=false;};
  },[project,originName,props.projects]);
  const name=group?.name ?? (project ? originName ?? emptyName ?? w.project : w.projects);
  const depth=useDepth();
  const initial=useContext(FirstProject);
  const first=group ? null : initial;
  const empty=!filtered && !cards.length && !questions.length && !ideas.length && !paused.length;
  const detail = mode==="inspector" ? cards.find(c=>c.cardId===active)?.runId : undefined;
  return <ForecastBatch ids={cards.map(c=>c.runId)} detail={detail} cards={cards}><MovingColumns mode={mode} launches={launches.current}>
    <Search name={name} list={props.list} create={props.create} disabled={props.catalogFailed || noProjects} query={query} search={search}/>
    <div ref={depth} className="if-tools">
      <h2 tabIndex={-1}>{w.projectBoard}</h2>
      <div className="if-tabs">{modes.map((m,i)=><button key={m} aria-pressed={mode===m} onClick={()=>switchTo(m)}>
        <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d={["M2 7V2h5m6 0h5v5m0 6v5h-5m-6 0H2v-5","M2 2h16v16H2zM7 2v16m6-16v16","M2 2h16v16H2zM12 2v16"][i]}/>
        </svg>{t[m]}</button>)}</div>
      <Picker title={w.all} options={runs} value={filter} choose={choose}/>
      <Picker area title={t.filters} options={new Map(data.cards.flatMap(c=>c.label ? [[c.label,c.label] as const] : []))}
        value={area} choose={narrow}/>
      {!(empty && first) && <>{props.newProject}{props.addExisting}</>}
    </div>
    {!!data.otherQuestions && all && (project !== null || group) && <p role="status">
      {groupWords.otherQuestions} {data.otherQuestions} <button type="button" onClick={all}>{groupWords.all}</button>
    </p>}
    {empty && first ? <div className="if-first">
      {first.bind ? w.firstProject : w.empty}
      {first.bind && props.addExisting ? props.addExisting : <button className="ip-primary" disabled={!first.bind && props.catalogFailed} onClick={first.bind ?? props.create}>
        {first.bind ? w.linkProject : w.create}
      </button>}
      {!first.bind && props.addExisting}
      {props.newProject}
      {!first.bind && add}
    </div> : <>
    {!cards.length && !questions.length && (filtered ?
      <p role="status">{t.filtered} <button onClick={()=>{choose("");search("");narrow("");}}>{t.reset}</button></p>
      : !ideas.length && !paused.length && <p>{noProjects ? groupWords.noProjects : w.empty}</p>)}
    {mode==="kanban" && pauses}
    {mode!=="kanban" ? <Focus covered={covered} group={group !== undefined} allProjects={!project} busy={busy} pauses={pauses} resume={resume} data={{...data,cards,ideas,questions,doneTotal}} inspect={mode==="inspector"} open={open}
      active={active} port={props.port} useThread={props.useThread} backlog={backlog} add={add} over={over} drop={drop}
      select={(id,inspect)=>{pick(id);if(inspect)switchTo("inspector");}}/> :
    <Columns doneTotal={doneTotal} cards={separate} onDragOver={over} onDrop={drop} backlog={{count:ideas.length,content:<>{add}{backlog}</>}}
      questions={questions.map(q=><div key={q.runId} className="ip-wait">
        <b>{projectQuestion(q.waiting) ?? reasons[q.waiting.reason]}</b><p>{origin(q)}</p>
        <button data-answer-for={covered.get(q.runId)} onClick={()=>open(q.runId, undefined, true)}>{q.waiting.reason==="result_ready" ? w.result : w.open}</button>
      </div>)}
      render={c=><article key={c.cardId} {...mark(c)} className="ip-card if-ticket" data-selected={active===c.cardId}>
        <button onClick={()=>open(c.runId,c.cardId)}>
          <small><AreaIcon label={c.label}/>{c.label || c.holder?.roleTitle || (c.state==="quality" ? c.runTitle : states[c.state])}
            {c.runState==="paused" && c.state!=="accepted" && <PauseIcon/>}
          </small>
          <b>{c.title}</b><CardForecast card={c} rev={c.runRev} runId={c.runId}/>{c.state==="quality" && <em>{states.quality}</em>}
          {c.waitingForSlot && <span>{w.waitingForSlot}</span>}
          {c.heldForFinishStarted && <span>{finishStartedWords.held}</span>}
          {c.waitingForMain && <span>{w.waitingForMain(c.waitingForMain)}</span>}
          {c.state==="rework" && <em data-state="rework">{states.rework} · {w.round} {c.round}</em>}
          {(several || group) && <span className="ip-origin" title={origin(c)}>{origin(c)}</span>}
        </button>
        {c.heldBy && <ProviderLimit provider={c.heldBy}/>}
        {c.waiting && <div className="ip-wait"><p>{cardReason(c.waiting.reason,c.waiting.params)}</p>
          <button onClick={()=>open(c.runId,c.cardId,true)}>{w.answer}</button></div>}
      </article>}
    />}
    </>}
    {editing && <EditIdea {...props} idea={editing} latest={data.ideas.find(i=>i.runId===editing.runId)} close={()=>edit(undefined)}/>}
  </MovingColumns></ForecastBatch>;
}
