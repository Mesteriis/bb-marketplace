import {useMemo,useSyncExternalStore} from 'react';
import {toast} from 'sonner';
import {TODAY_WINDOW_MS} from '../../core/active';

const key='makosh-sidebar:snooze:v1';
function read(){try{return localStorage.getItem(key)}catch{return null}}
function parse(raw:string|null):Record<string,number>{
 try{return Object.fromEntries(Object.entries(JSON.parse(raw??'{}')).filter((entry):entry is [string,number]=>typeof entry[1]==='number'&&Number.isFinite(entry[1])&&entry[1]>0))}catch{return {}}
}
function subscribe(fn:()=>void){
 const changed=(event:StorageEvent)=>{if(event.key===null||event.key===key)fn()};
 window.addEventListener(key,fn);window.addEventListener('storage',changed);
 return ()=>{window.removeEventListener(key,fn);window.removeEventListener('storage',changed)};
}
export function useSnoozes(){
 const raw=useSyncExternalStore(subscribe,read,read);
 return useMemo(()=>parse(raw),[raw]);
}
function save(id:string,until:number){
 const entries=Object.entries(parse(read())).filter(([,v])=>v>=Date.now()-TODAY_WINDOW_MS);
 try{localStorage.setItem(key,JSON.stringify({...Object.fromEntries(entries),[id]:until}));window.dispatchEvent(new Event(key))}
 catch{toast.error('Не удалось сохранить срок отложения')}
}
export async function chooseSnooze(id:string,value:string|undefined,quotaReset:()=>Promise<number|null>){
 const now=Date.now();
 if(value==='quota'){
  try{
   const until=await quotaReset();
   if(until&&until>Date.now())save(id,until);
   else toast.error('Провайдер не указал время следующего сброса квоты');
  }catch{toast.error('Не удалось получить время сброса квоты')}
  return;
 }
 if(value==='weekend'){
  const date=new Date(now);date.setDate(date.getDate()+((6-date.getDay()+7)%7||7));date.setHours(9,0,0,0);
  save(id,date.getTime());return;
 }
 if(value==='hours'||value==='date'){
  const hours=value==='hours';
  toast.custom(token=><form className="sidebar-snooze-form" onSubmit={event=>{
   event.preventDefault();
   const input=event.currentTarget.elements.namedItem('deadline') as HTMLInputElement;
   const until=hours?Date.now()+Number(input.value)*3600000:new Date(input.value).getTime();
   if(!Number.isFinite(until)||until<=Date.now()||until>8.64e15){input.setCustomValidity('Укажите будущий срок');input.reportValidity();return}
   save(id,until);toast.dismiss(token);
  }}><label>{hours?'Количество часов':'Дата и время возврата'}<input autoFocus required name="deadline" type={hours?'number':'datetime-local'} min={hours?0.01:undefined} step={hours?'any':undefined} onInput={e=>e.currentTarget.setCustomValidity('')}/></label>
  <button type="submit">Отложить</button><button type="button" onClick={()=>toast.dismiss(token)}>Отмена</button></form>,{duration:Infinity});return;
 }
 if(value==='resume')save(id,now);
 else if(['6','12','24','36'].includes(value??''))save(id,now+Number(value)*3600000);
}
