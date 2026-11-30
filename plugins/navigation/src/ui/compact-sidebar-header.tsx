import {useRef} from 'react';
export function CompactSidebarHeader({tab,onSelect,onCompose,width,controlSize,snoozing}:{tab:'now'|'projects'|'snoozed'|null;onSelect:(tab:'now'|'projects'|'snoozed')=>void;onCompose:()=>void;width:number;controlSize:number;snoozing:boolean}) {
 const root=useRef<HTMLDivElement>(null);
 const labels={now:'Сегодня',projects:'Проекты',snoozed:'Отложенные'};
 const icons={now:'◉',projects:'⌑',snoozed:'◷'};
 const tabs=snoozing?(['now','projects','snoozed'] as const):(['now','projects'] as const);
 const compact=width<(snoozing?260:180);
 if(tab===null||width<90)return <button type="button" title="Новый чат" aria-label="Новый чат" onClick={onCompose}>＋</button>;
 return <div ref={root} className={'makosh-navigation-sidebar-header'+(compact?' compact':'')} style={{height:controlSize,maxWidth:width}}><div role="tablist" aria-label="Раздел панели">{tabs.map(id=><button type="button" key={id} id={`makosh-sidebar-tab-${id}`} role="tab" aria-selected={tab===id} aria-controls={`makosh-sidebar-panel-${id}`} tabIndex={tab===id?0:-1} title={labels[id]} aria-label={labels[id]} onClick={()=>onSelect(id)} onKeyDown={event=>{
  const next=event.key==='Home'?'now':event.key==='End'?tabs[tabs.length-1]:event.key==='ArrowLeft'||event.key==='ArrowRight'?tabs[(tabs.findIndex(t=>t===id)+(event.key==='ArrowLeft'?-1:1)+tabs.length)%tabs.length]:null;
  if(next){event.preventDefault();onSelect(next);root.current?.querySelector<HTMLButtonElement>(`#makosh-sidebar-tab-${next}`)?.focus();}
 }}>{compact?icons[id]:labels[id]}</button>)}</div><button type="button" className="compose" title="Новый чат" aria-label="Новый чат" onClick={onCompose}>＋</button></div>;
}
