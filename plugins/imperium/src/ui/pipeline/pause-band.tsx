import { useState } from "react";
import type { ProjectCard, ProjectView, RunRow } from "./port.ts";
import { CardIcon } from "./card-icon.tsx";
import { finishStartedWords, reasons, words as w } from "../i18n/ru/pipeline.ts";

export type Paused = Pick<ProjectCard,"runId"|"runTitle"|"projectName"|"runRev"> & {mainClosed?:boolean} & Pick<RunRow, "finishStartedDone"|"finishStartedBlocked">;

export function pausedRuns(data:ProjectView):Paused[] {
  const paused=new Map<string,Paused>();
  if(data.paused) {
    for(const r of data.paused) paused.set(r.runId,{...r,runRev:r.rev});
  } else {
    for(const c of data.cards) if(c.runState==="paused")paused.set(c.runId,c);
  }
  // Одна и та же пауза приходит в paused и questions. Причина есть только во втором списке.
  for(const q of data.questions) if(q.waiting.reason==="main_thread_closed")
    paused.set(q.runId,{...q,runRev:q.rev,mainClosed:true});
  return [...paused.values()];
}

export function PauseBand({items,busy,resume,allProjects}:{
  items:Paused[];busy:boolean;resume:(item:Paused)=>void;allProjects:boolean;
}) {
  const [unfolded,unfold]=useState(false);
  if(!items.length)return null;
  return <div className="if-pauses">
      {items.slice(0,unfolded?undefined:1).map((c,i)=>
        <div className="if-pause-row" key={c.runId}>
          <CardIcon state="pause"/>
          <span><b>{allProjects ? c.projectName+" · "+c.runTitle : c.runTitle}</b> · {c.mainClosed ? reasons.main_thread_closed : c.finishStartedDone ? finishStartedWords.done : c.finishStartedBlocked !== undefined ? finishStartedWords.blocked(c.finishStartedBlocked) : w.pause}
            {c.mainClosed && <small>{w.closedThreadHint}</small>}
          </span>
          {!i && items.length>1 && <button aria-expanded={unfolded} aria-label={w.pause+" · "+items.length}
            onClick={()=>unfold(!unfolded)}>{items.length} <CardIcon state="chevron"/></button>}
          <button disabled={busy} onClick={()=>resume(c)}>{w.resume}</button>
        </div>)}
    </div>;
}

export function PauseIcon() {
  return <span className="if-pause-mark" role="img" aria-label={w.pause} title={w.pause}><CardIcon state="pause"/></span>;
}
