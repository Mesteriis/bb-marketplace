import { INTRODUCTION_PIPELINE } from "../../core/domain/introduction.ts";
import { Component, useLayoutEffect, useRef, type ReactNode } from "react";
import type { ForecastRunView, PipelineForecastView, ForecastPathStep } from "../../core/application/forecast/pipeline-view.ts";
import type { Card, RunRow, Run } from "./port.ts";
import { useForecast } from "./forecast-feed.tsx";
import { duration, futureSeatWait, headline, localTime, reason, remaining, stepName } from "./forecast-text.ts";

const sources={lead:"Оценка техлида",history:"По похожим работам",mixed:"План и история",actual:"Факт",none:"Без оценки"};
function changed(old:ForecastRunView,row:ForecastRunView){
  const before=old.ready, after=row.ready;
  const different=(a:unknown,b:unknown)=>JSON.stringify(a)!==JSON.stringify(b);
  if(old.version!==row.version || different(before.detail?.estimates,after.detail?.estimates))return "Изменился план";
  const rounds=new Map(old.cards.map(c=>[c.cardId,c.round]));
  if(row.cards.some(c=>c.round>(rounds.get(c.cardId)??c.round)))return "Карточка вернулась на доработку";
  if(different(before.gaps,after.gaps))return "Изменились данные об оценках";
  if(different(before.blockers,after.blockers)){
    return [...before.blockers,...after.blockers].some(b=>b.code==="provider_limit")?"Изменился лимит провайдера":"Изменились условия ожидания";
  }
  const route=(f:PipelineForecastView)=>f.detail?.p50Path.map(s=>[s.cardId,s.step]);
  if(different(route(before),route(after)))return "Изменились шаги, определяющие срок";
  if(old.scopeKey!==row.scopeKey)return "Изменился состав работ";
  if(old.asOf!==row.asOf && different([before.p50,before.p90],[after.p50,after.p90]))return "Обновлён остаток времени";
  return null;
}
function futureWaits(f:PipelineForecastView,items:readonly ForecastPathStep[],numbers:Map<string,number>,now:number){
  const queued=new Set(f.blockers.filter(r=>r.code==="seat_queue").map(r=>r.cardId));
  // Первая остановка карточки из текущей очереди уже показана среди причин сейчас.
  return items.map(s=>queued.delete(s.cardId) ? "" : futureSeatWait(s,numbers,now));
}
function Details({row,f,numbers,now}:{row:ForecastRunView;f:PipelineForecastView;numbers:Map<string,number>;now:number}) {
  const previous=useRef<ForecastRunView | null>(null);
  const old=previous.current;
  useLayoutEffect(()=>{previous.current=row;},[row]);
  const change=old && old!==row && old.runId===row.runId && row.ready===f ? changed(old,row) : null;
  const {detail,conditional,p50,p90}=f;
  const time=(at:number)=>localTime(at,row.asOf);
  const number=(id:string)=>numbers.has(id)?"№"+numbers.get(id)+" · ":"";
  const path=(items:readonly ForecastPathStep[],title:string)=>{
    const waits=futureWaits(f,items,numbers,now);
    return items.length>0 && <div>
    <b>{title}</b>
    {items.map((s,i)=><div key={i}>{number(s.cardId)}Время {s.stepName ?? stepName(s.step)} · {time(s.start)} – {time(s.finish)} · {sources[s.source]}
      {s.sampleCount>0 && " · похожих работ "+s.sampleCount}
      {waits[i] && <small>{waits[i]}</small>}
      {s.delay && s.delay.code!=="pool_busy" && <small>{reason(s.delay,numbers,row.asOf)}</small>}</div>)}
  </div>;
  };
  return <details style={{marginBlock:4,overflowWrap:"anywhere"}}>
    <summary style={{width:"fit-content",padding:"2px 6px"}}>Как рассчитано</summary>
    {change && <div>{change}</div>}
    {p50.status!=="actual" && p90.status!=="actual" &&
      (p50.status==="value" || p90.status==="value") && <div>{remaining(p50,now)} / {remaining(p90,now)}</div>}
    <div>{sources[f.source]}{f.sampleCount>0 && " · похожих работ "+f.sampleCount} · расчёт в {time(row.asOf)}</div>
    {f.method==="common_pace_100" && <small>Приближённый расчёт по 100 сценариям общего темпа</small>}
    {f.assumptions.includes("instant_summary") && <small>Без задержки публикации итога</small>}
    {f.assumptions.includes("rework_as_first_pass") && <small>Доработка как первый проход</small>}
    {[...f.blockers,...f.gaps].map((r,i)=><div key={i}>{reason(r,numbers,row.asOf)}{r.since!=null && " с "+time(r.since)}</div>)}
    {conditional && <div>{conditional.conditions.map(r=>reason(r,numbers,row.asOf)).join(" · ")} · после устранения задержки {remaining(conditional.p50)} / {remaining(conditional.p90)}</div>}
    {detail && <>
      {path(detail.p50Path,"Основной срок")}
      {path(detail.p90Path,"С запасом")}
      {detail.estimates.map((e,i)=><div key={i}>
        <b>{e.role} · круг {e.planRound} · {time(e.at)}</b>
        {e.author && <div>Автор · {e.author.join(" / ")} с</div>}
        {e.verify?.map((v,j)=><div key={j}>Проверка {j+1} · {v.join(" / ")} с</div>)}
        {e.finish && <div>Завершение · {e.finish.join(" / ")} с</div>}
      </div>)}
      {detail.history.map(h=><small key={h.cardId}>{number(h.cardId)}Похожих работ {h.sampleCount}, исключено {h.excluded}, незавершённых {h.unfinished}</small>)}
    </>}
  </details>;
}
function explanation(f:PipelineForecastView,numbers:Map<string,number>,now:number){
  const first=f.blockers.find(r=>r.code!=="pool_busy") ?? f.gaps[0];
  const seat=f.blockers.find(r=>r.code==="seat_queue" && r!==first);
  const condition=f.conditional?.conditions[0];
  const hasTime=[f.p50,f.p90,f.conditional?.p50,f.conditional?.p90].some(p=>p?.status==="value");
  let current=first ? reason(first,numbers,now) : "";
  if(condition?.code==="waiting_owner" && f.conditional?.p50.status==="value"){
    const no=condition.cardId && numbers.get(condition.cardId);
    current="После ответа"+(no?" на №"+no:"")+" ещё около "+duration(f.conditional.p50.remainingMs);
  }
  const future=futureWaits(f,f.detail?.p50Path ?? [],numbers,now).find(Boolean);
  if(!current && f.p50.status==="unknown")current="Недостаточно данных для расчёта";
  const limit=f.assumptions.includes("card_time_limit")?"С запасом до лимита «минут на карточку»":"";
  const rough=f.assumptions.includes("estimate_exceeded")?"Дольше оценки, срок грубый":"";
  return [hasTime?"Если дальше без возвратов":"",limit,rough,current,seat?reason(seat,numbers,now):"",future].filter(Boolean).join(" · ");
}
function RunLine({run,full=false,now}:{run:RunRow|Run;full?:boolean;now?:number}){
  const feed=useForecast();
  if(run.state==="backlog")return null;
  if(run.state==="stopped")return <small>Остановлена{"endedAt" in run && run.endedAt!=null && " в "+localTime(run.endedAt,now ?? run.endedAt)}</small>;
  if("waiting" in run && run.waiting?.reason==="result_ready" && run.state!=="done")
    return <b>Итог готов, ждём вас с {localTime(run.waiting.since,now ?? run.waiting.since)}</b>;
  if(!feed)return null;
  const row=feed.rows.get(run.runId);
  if(!row || row.version!==run.version || ("rev" in run && row.runRev!==run.rev))
    return <small>{feed.failed?"Нет данных · прогноз недоступен":"Нет данных · нет актуальной оценки"}</small>;
  const f=row.ready;
  const why=explanation(f,feed.numbers,feed.now);
  return <>
    <span style={{display:"block",fontWeight:600}}>{headline(f,row,run.state==="done",run.pipelineId===INTRODUCTION_PIPELINE)}</span>
    {why && <small>{why}</small>}
    {full && <Details f={f} row={row} numbers={feed.numbers} now={feed.now}/>}
  </>;
}
function CardLine({card,runId,rev,full=false}:{
  card:Pick<Card,"cardId"|"rev"|"round"|"state">;runId:string;rev?:number;full?:boolean;
}){
  const feed=useForecast();
  const row=feed?.rows.get(runId);
  if(!row || !feed || (rev!=null && row.runRev!==rev))return null;
  const f=row.cards.find(c=>c.cardId===card.cardId && c.rev===card.rev && c.round===card.round)?.forecast;
  if(!f)return null;
  const p=f.p50;
  if(!full) return p.status==="value" && !["cancelled","accepted","waiting_owner"].includes(card.state)
    ? <small data-slot data-eta="">ещё ~{remaining(p,feed.now)}</small> : null;
  return <div>
    {p.status==="actual" ? "Принято в "+localTime(p.at,row.asOf) : p.status==="value" ? "Осталось примерно "+remaining(p,feed.now) : remaining(p)}
    <small>{explanation(f,feed.numbers,feed.now)}</small>
    <Details f={f} row={row} numbers={feed.numbers} now={feed.now}/>
  </div>;
}

// Ошибка в дополнительных данных не должна размонтировать управление заявкой.
class ForecastGuard extends Component<{children:ReactNode; row?:ForecastRunView; fallback?:ReactNode}, {failed:boolean}> {
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  componentDidUpdate(prev:Readonly<typeof this.props>){
    if(this.state.failed && prev.row!==this.props.row)this.setState({failed:false});
  }
  render(){return this.state.failed ? this.props.fallback ?? null : this.props.children;}
}
export function RunForecast(props:Parameters<typeof RunLine>[0]){
  const row=useForecast()?.rows.get(props.run.runId);
  return <ForecastGuard row={row} fallback={<small>Прогноз недоступен</small>}><RunLine {...props}/></ForecastGuard>;
}
export function CardForecast(props:Parameters<typeof CardLine>[0]){
  const row=useForecast()?.rows.get(props.runId);
  return <ForecastGuard row={row}><CardLine {...props}/></ForecastGuard>;
}
