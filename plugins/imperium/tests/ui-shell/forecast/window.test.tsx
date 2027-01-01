// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Workspace } from "../../../src/ui/pipeline/workspace.tsx";
import { pipelinePort } from "../../../src/ui/rpc/pipeline-port.ts";
import { reason } from "../../../src/ui/pipeline/forecast-text.ts";

const now = new Date(2026, 11, 28, 14).getTime();
const value = (remainingMs:number) => ({status:"value", remainingMs, at:now+remainingMs});
const ready = { target:"result_ready", source:"lead", sampleCount:0, method:"common_pace_100",
  assumptions:[], gaps:[], blockers:[], p50:value(1200000),p90:value(4200000) };
const forecast = {...ready,target:"accepted",p50:value(154000),p90:value(235000)};
const run = {runId:"r",rev:5,version:2,state:"running",title:"Список дел",now:{kind:"working"},stageTitle:"Код"};
const cards = [7,8,9].map(no=>({no,cardId:String(no),rev:1,round:1,state:"work",title:"Задача "+no,
  after:no===8?["7"]:[],blocks:[],steps:[],returns:{used:0,limit:2}}));
const row = {runId:"r",runRev:5,version:2,scopeKey:"a",asOf:now,horizonMs:86400000,ready,
  cards:cards.map(c=>({...c,forecast}))};
const packet = {now,seq:1,forecasts:[row]};

it("показывает название проверки из версии и причину до плана", () => {
  const gap = { code: "no_estimate", step: "verify:3", stepName: "тестирования" };
  expect(reason(gap, new Map(), now)).toBe("Нет оценки тестирования");
  expect(reason({ code: "no_plan" }, new Map(), now)).toBe("Срок появится после плана");
  expect(reason({ code: "returns_exceeded", cardId: "5" }, new Map([["5", 5]]), now))
    .toBe("Лимит возвратов исчерпан, ждём решения по карточке №5");
});

it.each([
  ["card_time_limit", "С запасом до лимита «минут на карточку»"],
  ["estimate_exceeded", "Дольше оценки, срок грубый"],
])("подписывает допущение %s рядом со сроком", async (assumption, text) => {
  const v=await mount(async()=>({...packet,forecasts:[{...row,ready:{...ready,assumptions:[assumption]}}]}));
  try {
    await v.click("button.ip-row");
    expect(v.host.textContent).toContain("Если дальше без возвратов · "+text);
  } finally {await v.close();}
});

it("разделяет очередь сейчас и дальше и подписывает условие срока", async () => {
  const until=now+17*60000;
  const detail={estimates:[],history:[],p90Path:[],p50Path:[{
    cardId:"7",stageKey:"build",step:"verify:3",role:"review",source:"lead",sampleCount:0,
    start:until,finish:until+1000,delay:{code:"pool_busy",poolId:"reviewers",until},
  }]};
  let blockers:unknown[]=[];
  const v=await mount(async()=>({...packet,forecasts:[{...row,ready:{...ready,detail,blockers}}]}));
  try {
    await v.click("button.ip-row");
    expect(v.host.textContent).toContain("Если дальше без возвратов · Дальше №7 подождёт места до 14:17");
    expect(v.host.textContent).not.toContain("Все места заняты");
    blockers=[{code:"seat_queue",cardId:"8"}];
    await v.signal();
    expect(v.host.textContent).toContain("Ждёт места для запуска №8 · Дальше №7 подождёт места до 14:17");
    blockers=[{code:"seat_queue",cardId:"7"}];
    await v.signal();
    expect(v.host.textContent).toContain("Ждёт места для запуска №7");
    expect(v.host.textContent).not.toContain("Дальше №7");
  } finally {await v.close();}
});

async function mount(read:()=>Promise<unknown>) {
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  vi.useFakeTimers();
  const host=document.createElement("div");
  document.body.append(host);
  const root=createRoot(host);
  const queries:unknown[]=[];
  const port=pipelinePort({call:async(method,input)=>{
    if(method==="view.forecasts"){queries.push(input);return {ok:true,value:await read()};}
    if((input as {findingsFor?:string}|undefined)?.findingsFor)return {ok:true,value:[]};
    const data:Record<string,unknown>={"view.cards":null,"view.runs":{runs:[run]},"view.pipelines":{pipelines:[]},
      "view.changes":{seq:1,runs:[]}, "view.run":{now,run,cards,stages:[]}};
    return {ok:true,value:data[method]};
  }},{} as never);
  const click=(selector:string)=>act(async()=>host.querySelector<HTMLButtonElement>(selector)!.click());
  await act(async()=>root.render(<Workspace project={null} port={port}/>));
  return {host,queries,click,signal:()=>act(async()=>port.signal()),close:async()=>{
    await act(async()=>root.unmount());host.remove();vi.useRealTimers();
  }};
}

it("список, открытая заявка и карточка через пакетное чтение, такт при неизменном seq и сбой",async()=>{
  let failed=false;
  const v=await mount(async()=>{if(failed)throw Error();return packet;});
  try {
    const title="Готово примерно к 14:20, с запасом к 15:10";
    expect(v.host.querySelector("button.ip-row")?.textContent).toContain(title);
    await v.click("button.ip-row");
    expect(v.queries.at(-1)).toEqual({runIds:["r"],detailRunId:"r"});
    expect(v.host.textContent).toContain(title);
    await v.click(".ip-card>button");
    expect(v.host.querySelector("dialog")?.textContent).toContain("2 мин 34 с / 3 мин 55 с");
    const count=v.queries.length;
    failed=true;
    await act(async()=>vi.advanceTimersByTimeAsync(15000));
    expect(v.queries.length).toBe(count+1);
    expect(v.host.textContent).not.toContain(title);
    expect(v.host.textContent).toContain("Список дел");
    failed=false;
    await v.signal();
    expect(v.host.textContent).toContain(title);
  } finally {await v.close();}
});

it("уменьшает остаток на карточке между расчётами и подписывает допущение о доработке", async () => {
  const started = Date.now();
  const updated = { ...forecast, assumptions: ["rework_as_first_pass"] };
  const v = await mount(async () => ({
    ...packet, now: now + Date.now() - started,
    forecasts: [{ ...row, cards: row.cards.map(card => ({ ...card, forecast: updated })) }],
  }));
  try {
    await v.click("button.ip-row");
    const eta = () => v.host.querySelector("[data-eta]")?.textContent;
    expect(eta()).toBe("ещё ~2 мин 34 с");
    await act(async () => vi.advanceTimersByTimeAsync(15000));
    expect(eta()).toBe("ещё ~2 мин 19 с");
    await v.click(".ip-card>button");
    expect(v.host.querySelector("dialog")?.textContent).toContain("Доработка как первый проход");
  } finally { await v.close(); }
});

it("№7 ждёт, №8 зависит от неё, независимая №9 сохраняет 100 с. После ответа даты возвращаются",async()=>{
  const question={code:"waiting_owner",cardId:"7"};
  const unknown={...ready,p50:{status:"unknown"},p90:{status:"unknown"},blockers:[question],
    conditional:{conditions:[question],p50:{status:"value",remainingMs:1200000},p90:{status:"value",remainingMs:4200000}}};
  let waiting=true;
  const v=await mount(async()=>waiting?{...packet,forecasts:[{...row,ready:unknown,cards:row.cards.map(c=>({...c,
    forecast:c.no===9?{...forecast,p50:value(100000),p90:value(100000)}:unknown}))}]}:packet);
  try {
    await v.click("button.ip-row");
    expect(v.host.textContent).toContain("Если дальше без возвратов · После ответа на №7");
    expect(v.host.textContent).not.toContain("Нет данных / Нет данных");
    expect(v.host.textContent).not.toContain("14:20");
    expect(Array.from(v.host.querySelectorAll(".ip-card [data-eta]"),e=>e.textContent)).toEqual(["ещё ~1 мин 40 с"]);
    waiting=false;
    await v.signal();
    expect(v.host.textContent).toContain("Готово примерно к 14:20");
  } finally {await v.close();}
});

it("не публикует запоздалый ответ и чужую ревизию, версию или круг",async()=>{
  let resolve!: (p:unknown)=>void;
  let next:unknown=packet;
  const v=await mount(()=>Promise.resolve(next));
  try {
    await v.click("button.ip-row");
    next=new Promise(r=>resolve=r);
    await v.signal();
    const count=v.queries.length;
    next={...packet,forecasts:[{...row,runRev:4}]};
    await v.signal();await v.signal();
    expect(v.queries.length).toBe(count);
    await act(async()=>resolve(packet));
    expect(v.queries.length).toBe(count+1);
    expect(v.host.textContent).not.toContain("14:20");
    next={...packet,forecasts:[{...row,version:1}]};
    await v.signal();
    expect(v.host.textContent).not.toContain("14:20");
    next={...packet,forecasts:[{...row,cards:row.cards.map(c=>({...c,round:2}))}]};
    await v.signal();
    expect(v.host.textContent).toContain("14:20");
    expect(v.host.querySelector("[data-eta]")).toBeNull();
    v.host.hidden=true;
    await v.signal();
    const hidden=v.queries.length;
    await act(async()=>vi.advanceTimersByTimeAsync(60000));
    expect(v.queries.length).toBe(hidden);
  } finally {await v.close();}
});

it("смена суток по времени окна, пробелы, горизонт и фактическая готовность", async()=>{
  const {localTime}=await import("../../../src/ui/pipeline/forecast-text.ts");
  expect(localTime(Date.UTC(2026,11,28,23,20),Date.UTC(2026,11,28,22),"Europe/Madrid")).toBe("29.12.2026 00:20");
  let next:unknown={...row,ready:{...ready,p90:{status:"beyond"}}};
  const v=await mount(async()=>({...packet,forecasts:[next]}));
  try {
    await v.click("button.ip-row");
    expect(v.host.textContent).toContain("С запасом — за горизонтом");
    next={...row,ready:{...ready,p50:{status:"reestimate"},p90:{status:"unknown"},gaps:[{code:"no_estimate",step:"review"}]}};
    await v.signal();
    expect(v.host.textContent).toContain("Оценка превышена");
    expect(v.host.textContent).toContain("Нет оценки ревью");
    expect(v.host.textContent).toContain("Изменились данные об оценках");
    next={...row,readySource:"result_ready",ready:{...ready,p50:{status:"actual",at:now},p90:{status:"actual",at:now}}};
    await v.signal();
    expect(v.host.textContent).toContain("Итог готов, ждём вас с 14:00");
    next={...row,readySource:"done",ready:{...ready,p50:{status:"actual",at:now},p90:{status:"actual",at:now}}};
    await v.signal();
    expect(v.host.textContent).toContain("Принято в 14:00");
  } finally {await v.close();}
});

it("не показывает карточки другой версии и переживает повреждённый ответ",async()=>{
  let next:unknown={...row,version:3};
  const v=await mount(async()=>({...packet,forecasts:[next]}));
  try {
    await v.click("button.ip-row");
    expect(v.host.querySelector("[data-eta]")).toBeNull();
    next={...row,ready:null};
    await v.signal();
    expect(v.host.textContent).toContain("прогноз недоступен");
    expect(v.host.textContent).toContain("Список дел");
  } finally {await v.close();}
});
