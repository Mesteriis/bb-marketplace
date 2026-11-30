import {useRef} from 'react';
const tabs=['now','projects','snoozed'] as const;
export type SidebarTab=typeof tabs[number];
export function SidebarTabs({tab,onChange,onCompose}:{tab:SidebarTab;onChange:(tab:SidebarTab)=>void;onCompose:()=>void}) {
 const root=useRef<HTMLDivElement>(null);
 return <div className="sidebar-heading" ref={root}><div role="tablist" aria-label="Раздел панели" className="sidebar-tabs">{tabs.map(id=><button key={id} id={`makosh-sidebar-tab-${id}`} role="tab" aria-selected={tab===id} aria-controls={`makosh-sidebar-panel-${id}`} tabIndex={tab===id?0:-1} onClick={()=>onChange(id)} onKeyDown={event=>{
  const next=event.key==='Home'?'now':event.key==='End'?'snoozed':event.key==='ArrowLeft'||event.key==='ArrowRight'?tabs[(tabs.indexOf(id)+(event.key==='ArrowLeft'?-1:1)+tabs.length)%tabs.length]:null;
  if(next){event.preventDefault();onChange(next);root.current?.querySelector<HTMLButtonElement>(`#makosh-sidebar-tab-${next}`)?.focus();}
 }}>{id==='now'?'Сегодня':id==='projects'?'Проекты':'Отложенные'}</button>)}</div><button type="button" className="compose-thread" aria-label="Новый чат" title="Новый чат" onClick={onCompose}>＋</button></div>;
}
