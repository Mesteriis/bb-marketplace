import { finishStartedWords } from "../i18n/ru/pipeline.ts";
import type { ForecastReason, PipelineForecastView, ForecastRunView, ConditionalPosition, ForecastPosition, ForecastPathStep } from "../../core/application/forecast/pipeline-view.ts";

export function duration(ms:number) {
  const seconds=Math.ceil(ms/1000);
  return [Math.floor(seconds/3600)+" ч",Math.floor(seconds%3600/60)+" мин",seconds%60+" с"]
    .filter(part=>!part.startsWith("0 ")).join(" ") || "0 с";
}
export function localTime(at:number, now:number, timeZone?:string) {
  const date=new Intl.DateTimeFormat("ru-RU",{day:"2-digit",month:"2-digit",year:"numeric",timeZone});
  const clock=new Intl.DateTimeFormat("ru-RU",{hour:"2-digit",minute:"2-digit",timeZone});
  return (date.format(at)===date.format(now)?"":date.format(at)+" ")+clock.format(at);
}
const roles:Record<string,string>={author:"автора",review:"ревью",test:"тестирования",commands:"команд",quality:"качества",check:"проверки",finish:"слияния",summary:"итога"};
export const stepName=(s?:string)=>roles[s?.split(/[:.\-]/)[0] ?? ""] ?? "шага";
const reasons:Record<string,string>={
  waiting_owner:"Ждём вашего ответа", returns_exceeded:"Лимит возвратов исчерпан, ждём решения по карточке",
  finish_started:finishStartedWords.held,
  bb_queue:"Ждёт места в BB", seat_queue:"Ждёт места для запуска",
  pool_busy:"По расчёту нет свободного места", pool_unknown:"Неизвестно, когда освободится место",
  provider_limit:"Лимит провайдера", paused:"Заявка на паузе", no_plan:"Срок появится после плана",
  invalid_estimate:"Оценка не подошла", tail_unknown:"Нет верхней границы оценки",
  incomplete:"Не хватает данных о ходе работы", reestimate:"Оценка превышена",
  task_graph_corrupt:"Не удалось проверить зависимости", method_unavailable:"Расчёт недоступен",
  no_history:"Недостаточно похожих работ", dependency:"Ожидается завершение карточки",
};
export function reason(r:ForecastReason,numbers:Map<string,number>,now:number) {
  const no=r.cardId && numbers.get(r.cardId);
  const name=r.code==="no_estimate" ? "Нет оценки "+(r.stepName ?? stepName(r.step)) :
    Object.hasOwn(reasons,r.code) ? reasons[r.code] : "Недостаточно данных для расчёта";
  return name+(no?" №"+no:"")+(r.provider?" · "+r.provider:"")+
    (r.until!=null ? (r.code==="provider_limit"?" · повтор не раньше ":" до ")+localTime(r.until,now):"");
}
export function futureSeatWait(step:ForecastPathStep,numbers:Map<string,number>,now:number) {
  const delay=step.delay;
  if(delay?.code!=="pool_busy" || delay.until==null || delay.until<=now)return "";
  const no=numbers.get(step.cardId);
  return "Дальше "+(no==null?"":"№"+no+" ")+"подождёт места до "+localTime(delay.until,now);
}
export function remaining(p:ConditionalPosition | ForecastPosition,now?:number) {
  switch(p.status){
    case "value":return duration("at" in p && now!==undefined ? Math.max(0,p.at-now) : p.remainingMs);
    case "beyond":return "за горизонтом";
    case "cancelled":return "Отменено";
    case "stopped":return "Остановлена";
    case "reestimate":return "Оценка превышена";
    default:return "Нет данных";
  }
}
export function headline(f:PipelineForecastView,row:ForecastRunView,done=false,introduction=false){
  const {p50,p90}=f;
  if(p50.status==="actual")return (introduction&&done?"Завершено в ":row.readySource==="done"?"Принято в ":done?"Итог готов с ":"Итог готов, ждём вас с ")+localTime(p50.at,row.asOf);
  const a=p50.status==="value"?"Готово примерно к "+localTime(p50.at,row.asOf):remaining(p50);
  if(p90.status==="value")return a+", с запасом к "+localTime(p90.at,row.asOf);
  return p90.status==="beyond" ? a+" · С запасом — за горизонтом" : a;
}
