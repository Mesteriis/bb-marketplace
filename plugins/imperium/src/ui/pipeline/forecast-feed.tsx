import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { ForecastRunView } from "../../core/application/forecast/pipeline-view.ts";
import type { PipelinePort } from "./port.ts";
import { readWithin } from "./live.ts";

type Clock = {
  tick: number;
  anchor: RefObject<HTMLDivElement | null>;
  read: PipelinePort["forecasts"];
  queue: RefObject<Promise<void>>;
};
export const ForecastClock = createContext<Clock | null>(null);
type Feed = { rows: Map<string,ForecastRunView>; numbers: Map<string,number>; failed: boolean; now: number };
const Results = createContext<Feed | null>(null);
export const useForecast = () => useContext(Results);

export function ForecastBatch({ ids, detail, version, cards = [], children }: {
  ids: string[]; detail?: string; version?:number; cards?: readonly {cardId:string; no:number}[]; children:ReactNode;
}) {
  const clock = useContext(ForecastClock);
  const [feed,set] = useState<Omit<Feed,"numbers"> & { receivedAt:number }>();
  const request = JSON.stringify({runIds:[...new Set(detail ? [detail,...ids] : ids)], detailRunId:detail});
  const last = useRef(request);
  const {tick,read,anchor,queue}=clock ?? {};
  useLayoutEffect(()=>{
    if (last.current !== request || !tick) set(undefined);
    last.current=request;
    if (!read || !queue || !anchor || !tick) return;
    let live=true;
    const visible=()=>live && !document.hidden && anchor.current && !anchor.current.closest('[hidden],[inert],[aria-hidden="true"]');
    const {runIds,detailRunId}=JSON.parse(request) as {runIds:string[];detailRunId?:string};
    // Отменённые поколения пропускают чтение. В очереди остаётся только последний вид.
    queue.current=queue.current.then(async()=>{
      const rows=new Map<string,ForecastRunView>();
      let now=0;
      for(let i=0;i<runIds.length;i+=50){
        if(!visible())return;
        const batch=runIds.slice(i,i+50);
        const packet=await readWithin(read(batch,i===0 ? detailRunId : undefined));
        if(!visible())return;
        now=packet.now;
        for(const row of packet.forecasts) if(batch.includes(row.runId) && (version===undefined || version===row.version)) {
          if(!row.ready || !Array.isArray(row.cards)) throw Error("invalid_forecast");
          rows.set(row.runId,row);
        }
      }
      if(visible())set({rows,failed:false,now,receivedAt:Date.now()});
    }).catch(()=>{if(live)set({rows:new Map(),failed:true,now:0,receivedAt:Date.now()});});
    return ()=>{live=false;};
  },[request,tick,read,anchor,queue,version]);
  const value=feed && tick && last.current===request
    ? {...feed,now:feed.now+Math.max(0,Date.now()-feed.receivedAt),numbers:new Map(cards.map(c=>[c.cardId,c.no]))} : null;
  return <Results.Provider value={value}>{children}</Results.Provider>;
}
