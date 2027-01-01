// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { Board } from "../../src/ui/pipeline/board.tsx";
import { Inspector } from "../../src/ui/pipeline/inspector.tsx";
import { pipelinePort } from "../../src/ui/rpc/pipeline-port.ts";
import type { Snapshot, PipelinePort } from "../../src/ui/pipeline/port.ts";
import { RUN_REQUIREMENTS_EXAMPLES as examples } from "../support/requirements-examples.ts";
import { mount, unmountAll } from "./owner-rpc-kit.tsx";

Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
afterEach(unmountAll);
const sha="a".repeat(40), head="b".repeat(40);
const check={command:"npm test",criterionId:"command-1",exitCode:0,timedOut:false,durationMs:20,tail:"Найдена одна запись"};
const step={taskId:"work-b",kind:"commands",state:"pass",round:2,step:4,checkRunId:"last",commands:[{...check,criterionId:"other"},check]};
const card={kind:"work",state:"accepted",title:"Поиск",round:2,cardId:"work-b",no:7,after:[],blocks:[],returns:{used:1,limit:2},
  steps:[{...step,step:0,checkRunId:"first"},step,{kind:"test",state:"pass",round:2,verifyTaskId:"verify-b",attemptId:"attempt-b",text:"Проверено"}]};
const snapshot=examples[1].requirements;
const data={run:{runId:"r",rev:8,version:2,state:"waiting_owner",title:"Список дел",resultHead:head,now:{kind:"waiting_owner"},
  waiting:{reason:"result_ready",actions:["accept_merge","accept_keep"]}},cards:[{...card,cardId:"work-a",no:5,steps:[{...step,taskId:"work-a",checkRunId:"a"}]},card],stages:[],
  requirements:{...snapshot,rows:snapshot.rows.map(r=>({...r,evidence:r.evidence.map(e=>e.kind==="command"?{...e,taskId:"work-b",step:4,round:2,checkRunId:"last"}:e)}))}};
const send=vi.fn(async()=>true);
const button=(text:string)=>Array.from(document.querySelectorAll("button")).find(b=>b.textContent===text)!;
const click=async(el:HTMLElement)=>act(async()=>{el.focus();el.click();});
const board=(value:unknown=data,commit:PipelinePort["commit"]=vi.fn())=><Board data={value as Snapshot} busy={false} send={send} back={()=>{}} commit={commit}/>;

it("сначала проблемы, из R1 к последней команде №7, обратно и к общей проверке",async()=>{
  const {host}=mount(board());
  expect(host.textContent).toContain("Выполнено 1 · Не проверено 1 · Не сделано 1");
  const rows=host.querySelectorAll<HTMLElement>("[data-requirement]");
  expect(Array.from(rows,r=>r.dataset.requirement)).toEqual(["R2","R3","R1"]);
  await click(rows[2]!.querySelector("summary")!);
  await click(button("№7 · Команды · круг 2"));
  const outputs=host.querySelectorAll<HTMLDetailsElement>("dialog .ip-command");
  expect(Array.from(outputs,e=>e.open)).toEqual([false,false,false,true]);
  expect(document.activeElement).toBe(outputs[3]!.querySelector("summary"));
  await click(host.querySelector("dialog [data-part=actions] button")!);
  expect(document.activeElement).toBe(rows[2]!.querySelector("summary"));
  expect(rows[2]!.textContent).toContain("npm test -- search.test.ts");
  expect(rows[2]!.textContent).toContain("Код выхода 0");
  await click(button("№7 · Тестирование · круг 2"));
  expect(document.activeElement?.textContent).toContain("Проверено");
  await click(button("R1"));
  expect(document.activeElement).toBe(rows[2]!.querySelector("summary"));
});

it("помещает непроверенное вживую первым и читает снимок только по нажатию", async () => {
  const png = "iVBORw0KGgo=";
  const call = vi.fn(async () => ({ ok: true, value: { id: "shot-r1", png, sha256: "a".repeat(64) } }));
  const port = pipelinePort({ call } as never, {} as never);
  const value = { ...data, requirements: { ...data.requirements, rows: data.requirements.rows.map(row => {
    if (row.id === "R3") return { ...row, level: "запуск", reasonText: "Не найден браузер", live: { id: "R3", state: "unchecked", reason: "Не найден браузер" } };
    if (row.id === "R1") return { ...row, level: "окно", live: { id: "R1", state: "pass", did: "Нажал Enter", saw: "Видна запись", shot: "shot-r1" } };
    return row;
  }) } } as unknown as Snapshot;
  const { host } = mount(<Board data={value} busy={false} send={send} back={() => {}} liveShot={port.liveShot}/>);
  const rows = host.querySelectorAll<HTMLElement>("[data-requirement]");
  expect(Array.from(rows, row => row.dataset.requirement)).toEqual(["R3", "R2", "R1"]);
  expect(rows[0]?.querySelector("summary")?.textContent).toContain("Не найден браузер");
  expect(call).not.toHaveBeenCalled();
  await click(rows[2]!.querySelector("summary")!);
  expect(rows[2]?.textContent).toContain("Нажал Enter");
  expect(rows[2]?.textContent).toContain("Видна запись");
  await click(button("Показать снимок"));
  expect(call).toHaveBeenCalledWith("view.live_shot", { runId: "r", shotId: "shot-r1" });
  expect(rows[2]?.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
});

it("обе приёмки привязаны к показанному итогу, старое сохранение ветки не меняется",async()=>{
  const {rerender}=mount(board());
  for(const [label,merge] of [["Принять и влить",true],["Принять, ветку оставить",false]] as const){
    await click(button(label));
    expect(send).toHaveBeenLastCalledWith({name:"pipeline.run.accept",scope:{campaign:"r"},expectedRev:8,payload:{merge,shown_head:head}});
  }
  rerender(board({...data,...examples[2]}));
  await click(button("Принять, ветку оставить"));
  expect(send.mock.lastCall).toMatchObject([{payload:{merge:false}}]);
  expect(JSON.stringify(send.mock.lastCall)).not.toContain("shown_head");
});

it("старая заявка — две работы с проверками без вымышленных исходов",()=>{
  const {host}=mount(board({...data,...examples[2],run:{...data.run,state:"done",waiting:null}}));
  expect(host.textContent).toContain("Связи с требованиями не записывались");
  expect(host.textContent).toContain("Рабочих карточек с проверками · 2");
  expect(host.textContent).not.toContain("Выполнено");
});

it("коммит запрашивается по ключу, недоступный объект сохраняет SHA, поздний ответ не переносится",async()=>{
  let finish!:(v:unknown)=>void;
  const call=vi.fn(()=>new Promise(r=>finish=r));
  const port=pipelinePort({call} as never,{} as never);
  const {host,rerender}=mount(board(data,port.commit));
  const open=()=>click(host.querySelector<HTMLElement>('[data-proof="card-a-1"]')!);
  await open();
  expect(call).toHaveBeenCalledWith("view.run",{runId:"r",proofKey:"card-a-1"});
  await act(async()=>finish({ok:false,code:"not_found"}));
  expect(host.textContent).toContain("Коммит недоступен");
  expect(host.textContent).toContain(sha);
  await open();
  rerender(board({...data,run:{...data.run,runId:"other"}},port.commit));
  await act(async()=>finish({ok:true,value:{sha,subject:"Старая версия",files:["one.ts"]}}));
  expect(host.textContent).not.toContain("Старая версия");
});

it("Инспектор даёт обратный путь по фактам заявки",async()=>{
  const open=vi.fn();
  await act(async()=>{mount(<Inspector item={{...card,runId:"r"} as never} port={{run:async()=>data} as never} open={open}/>);});
  await click(button("R1"));
  expect(open).toHaveBeenCalledWith("R1");
});

it("смена ревизии убирает старое выделение, несовпадающий снимок нельзя принять",async()=>{
  const {host,rerender}=mount(board());
  await click(host.querySelector<HTMLElement>('[data-requirement="R1"] summary')!);
  await click(button("№7 · Команды · круг 2"));
  expect(host.querySelector("dialog")).toBeTruthy();
  rerender(board({...data,run:{...data.run,rev:9,resultHead:"d".repeat(40)}}));
  expect(host.querySelector("dialog")).toBeNull();
  expect(button("Принять и влить").disabled).toBe(true);
  expect(button("Принять, ветку оставить").disabled).toBe(true);
  expect(host.textContent).toContain("Итог изменился");
});

it("в ходе работы видны текущая карточка, роль, задержка и обратная ссылка",async()=>{
  const {host}=mount(board({...data,...examples[0],run:{...data.run,state:"running",waiting:null,now:{kind:"working"}},
    cards:[{...card,cardId:"work-a",state:"review",holder:{roleTitle:"Ревьюер"},waitingForSlot:true}]}));
  const row=host.querySelector<HTMLElement>('[data-requirement="R1"]')!;
  expect(row.textContent).toContain("№7");
  expect(row.textContent).toContain("Ревьюер");
  expect(row.textContent).toContain("Ждёт места в BB");
  expect(row.textContent).toContain("Ревью · следующий шаг");
});

it("из сводки открываются разные коммиты итога и проверенной сборки",async()=>{
  const read=vi.fn(async(_id:string,key:string)=>({sha:key==="summary:checked"?sha:head,
    parent:null,subject:"Сохранить фильтр",files:["filter.ts"],truncated:false}));
  const {host}=mount(board(data,read));
  for(const key of ["summary:checked","summary:result"]){
    await click(host.querySelector<HTMLElement>('[data-proof="'+key+'"]')!);
    expect(read).toHaveBeenLastCalledWith("r",key);
    expect(host.textContent).toContain("filter.ts");
  }
});

it("до снимка SHA не открывается, ссылка на нужный вывод остаётся",async()=>{
  const {host}=mount(board({...data,run:{...data.run,state:"running",waiting:null},
    requirements:{...data.requirements,mode:"live"}}));
  expect(host.querySelector("[data-proof]")).toBeNull();
  await click(host.querySelector<HTMLElement>('[data-requirement="R1"] summary')!);
  await click(button("№7 · Команды · круг 2"));
  expect(host.querySelector("dialog .ip-command[open] pre")?.textContent).toBe("Найдена одна запись");
});

it("без снимка приёмка закрыта до успешного перечитывания, старый режим доступен",async()=>{
  const reload=vi.fn();
  const render=(requirements:unknown)=><Board data={{...data,requirements} as unknown as Snapshot}
    busy={false} send={send} back={()=>{}} reload={reload}/>;
  const {host,rerender}=mount(render({status:"unavailable"}));
  expect(host.textContent).toContain("Не удалось прочитать результаты проверки требований");
  const accepts=()=>[button("Принять и влить").disabled,button("Принять, ветку оставить").disabled];
  expect(accepts()).toEqual([true,true]);
  await click(button("Перечитать"));
  expect(reload).toHaveBeenCalledOnce();
  expect(accepts()).toEqual([true,true]);
  rerender(render(data.requirements));
  expect(accepts()).toEqual([false,false]);
  rerender(render({status:"legacy"}));
  expect(accepts()).toEqual([false,false]);
});
