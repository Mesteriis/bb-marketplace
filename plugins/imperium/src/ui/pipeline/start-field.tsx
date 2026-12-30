import { createContext, useContext, useEffect, useRef, useState } from "react";
import { focusWords as t, words as w } from "../i18n/ru/pipeline.ts";
import type { UseExecutorThread } from "../right-pane/ports.ts";
import type { Draft, Idea, PipelinePort, Run, RunRow } from "./port.ts";
import { readWithin } from "./live.ts";

export const Prompts = createContext<Map<string,string> | null>(null);
type Props = {
  busy:boolean; send:(draft:Draft)=>Promise<unknown>;
  useThread?:UseExecutorThread;
  expanded?:boolean; onClose?:()=>void; onStarted?:(rect:DOMRect)=>void;
};

function Source({id,useThread}:{id:string;useThread:UseExecutorThread}) {
  const thread=useThread(id);
  return <button type="button" onClick={thread.open}>{w.sourceThread}</button>;
}

export function StartField(props:Props & ({item:RunRow;port:Pick<PipelinePort,"run">} | {item:Idea | Run;port?:never})) {
  const [shown,show]=useState(false);
  if (!shown && !props.expanded)
    return <button className="if-start" disabled={props.busy} onClick={()=>show(true)}>{w.start}</button>;
  const close=()=>{show(false);props.onClose?.();};
  if(props.port) return <ListPreview {...props} port={props.port} onClose={close}/>;
  return <StartForm {...props} item={props.item} onClose={close}/>;
}

// В списке нет текста заявки. Читаем его до показа кнопки отправки.
function ListPreview(props:Props & {item:RunRow;port:Pick<PipelinePort,"run">}) {
  const {item,port}=props;
  const [run,setRun]=useState<Run>();
  const [failed,fail]=useState(false);
  const [retry,again]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    fail(false);
    readWithin(port.run(item.runId),signal).then(({run})=>{
      if(signal.aborted)return;
      if(run.runId!==item.runId || run.state!=="backlog" || typeof run.text!=="string")fail(true);
      else setRun(run);
    }).catch(()=>{if(!signal.aborted)fail(true);});
    return ()=>controller.abort();
  },[port,item,retry]);
  if(!run || failed) return <div className="if-prompt">
    {failed ? <span role="alert">{w.failed} <button onClick={()=>{setRun(undefined);again(retry+1);}}>{w.retry}</button></span> : w.loading}
    <button onClick={props.onClose}>{w.cancel}</button>
  </div>;
  return <StartForm {...props} item={{...item,...run}}/>;
}

function StartForm({item,busy,send,useThread,onStarted,onClose}:Props & {item:Idea | Run}) {
  const id=item.runId;
  const field=useRef<HTMLDivElement>(null);
  const drafts=useContext(Prompts);
  const [text,edit]=useState(()=>drafts?.get(id) ?? "");
  const [shown,remember]=useState(item.rev);
  const [changed,notice]=useState(false);
  const submitted=useRef<number | undefined>(undefined);
  useEffect(()=>{
    // После отказа по ревизии новая версия уже показана. Следующее нажатие относится к ней.
    if(submitted.current===shown && shown!==item.rev){
      submitted.current=undefined;
      remember(item.rev);
      notice(true);
    }
  },[item.rev,shown]);
  const size=[...text].length;
  const disabled=busy || size>8000 || !Number.isInteger(item.rev) || typeof item.text!=="string";
  async function submit() {
    if (disabled) return;
    if(shown!==item.rev) {
      remember(item.rev);
      notice(true);
      field.current?.querySelector<HTMLElement>(".if-request")?.focus();
      return;
    }
    const rect=field.current?.closest(".ip-idea")?.getBoundingClientRect();
    submitted.current=item.rev;
    if(await send({name:"pipeline.run.start",scope:{campaign:id},expectedRev:item.rev,payload:text.trim()?{prompt:text}:{}})){
      if(rect)onStarted?.(rect);
      drafts?.delete(id);
      onClose?.();
    }
  }
  return <div ref={field} className="if-prompt" onKeyDown={e=>{
    if(e.key==="Escape" && !e.nativeEvent.isComposing){e.preventDefault();e.stopPropagation();onClose?.();}
  }}>
    <div className="if-source">
      <strong>{w.requestText}</strong>
      {item.source==="chat" && <span>{w.fromChat}</span>}
      {item.source==="cli" && <span>{w.fromCli}</span>}
      {item.source==="chat" && item.thread && useThread && <Source id={item.thread.threadId} useThread={useThread}/>}
    </div>
    {(changed || shown!==item.rev) && <p role="status">{w.requestChanged}</p>}
    {item.source==="review" && <p>{w.reviewFindingNotice}</p>}
    <div className="if-request" key={item.rev} tabIndex={0} aria-label={w.requestText}>{item.text}</div>
    {item.source==="review" && item.reference && <details>
      <summary>{w.reviewReference}</summary>
      <div className="if-request">{item.reference}</div>
    </details>}
    <label>{t.prompt}
      <textarea rows={3} autoFocus disabled={busy} placeholder={t.optional} value={text}
        onChange={e=>{edit(e.target.value);drafts?.set(id,e.target.value);}}
        onKeyDown={e=>{
          if (!e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey) && e.key==="Enter") {e.preventDefault();void submit();}
        }}/>
    </label>
    {size>=7600 && <small aria-live="polite">{size} / 8000</small>}
    <button disabled={busy} onClick={onClose}>{w.cancel}</button>
    <button className="ip-primary" disabled={disabled} onClick={submit}>{w.start}</button>
  </div>;
}
