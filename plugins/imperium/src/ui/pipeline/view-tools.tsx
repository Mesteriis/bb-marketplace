import { HeaderActions } from "./header-slot.tsx";
import { CardIcon } from "./card-icon.tsx";
import { useEffect, useRef } from "react";
import { focusWords as t, words as w } from "../i18n/ru/pipeline.ts";
import { Wings } from "./wings.tsx";
export const modes = ["focus","kanban","inspector"] as const;
export type Mode = typeof modes[number];
export function storedMode(): Mode {
  try {
    const value = localStorage.getItem("imperium.board.mode");
    return modes.find(m=>m===value) ?? "focus";
  } catch {return "focus";}
}
export function Search({name,list,create,disabled,query,search}:{
  name:string;list:()=>void;create:()=>void;disabled:boolean;query:string;search:(s:string)=>void;
}) {

  const ref = useRef<HTMLInputElement>(null);
  useEffect(()=>{
    function key(e:KeyboardEvent) {
      if(e.key!=="/" || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented ||
        (e.target instanceof Element && e.target.closest("input,textarea,select,[contenteditable=true],dialog")) ||
        !ref.current?.getClientRects().length || ref.current.closest('[aria-hidden=true],[inert]') || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      ref.current.focus();
    }
    document.addEventListener("keydown",key);
    return ()=>document.removeEventListener("keydown",key);
  },[]);
  const actions = <>
    <label className="if-search"><CardIcon state="search"/><input type="search" aria-label={t.search} placeholder="/" ref={ref} value={query} onChange={e=>search(e.target.value)}/></label>
    <button onClick={list}>{w.list}</button><button disabled={disabled} className="ip-primary" onClick={create}>＋ {w.create}</button>
  </>;
  return <HeaderActions fallback={<div className="if-top">
    <Wings/><strong>{t.brand}</strong><span>/</span><span className="if-letter">{name[0]?.toUpperCase()}</span><b>{name}</b>
    {actions}
  </div>}>{actions}</HeaderActions>;
}

export function Picker({title,options,value,choose,area=false}:{
  title:string;options:Map<string,string>;value:string;choose:(id:string)=>void;area?:boolean
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  function close(){
    if(!ref.current) return;
    ref.current.open=false;
    ref.current.querySelector("summary")?.focus();
  }
  return <details className={area?"if-area":"if-filter"} ref={ref}
    onKeyDown={e=>{if(e.key==="Escape") close();}}
    onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open=false;}}>
    <summary><CardIcon state={area?"filter":"list"}/><span>{options.get(value) || value || title}{value && " · 1"}</span><CardIcon state="chevron"/></summary>
    <div>{[["",title],...options].map(([id,name])=>
      <button key={id} aria-pressed={value===id} onClick={()=>{choose(id!);close();}}>{name}</button>)}</div>
  </details>;
}
