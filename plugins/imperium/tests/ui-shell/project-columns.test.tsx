// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, expectTypeOf, it, vi } from "vitest";
import { Workspace } from "../../src/ui/pipeline/workspace.tsx";
import type { PipelinePort, ProjectCard } from "../../src/ui/pipeline/port.ts";

const titles = ["Бэклог","В очереди","Разработка","Проверки","Ревью","Тестирование","Слияние","Готово","Ждёт ответа"];
const run = { runId:"r",projectId:"p",projectName:"Проект", title:"Todo", state:"running", now:{kind:"working"} };
const cards = ["new","work","rework","commands","review","test","merging","accepted","waiting_owner","work"].map((state,i) => ({
  cardId:String(i), no:i+1, title:"Задача "+i, state, rev:3, round:i===9?1:2, runId:"r", runTitle:"Todo",
  projectId:"p", projectName:"Проект", waitingForSlot:i===9, after:[], blocks:[], returns:{used:1,limit:2},
  waiting: i===8 ? {cardId:"8",reason:"silent",actions:["repeat"]} : null,
}));
const idea = {runId:"b",rev:6,title:"Сроки",text:"Сроки",projectId:"p",pipelineId:"d",projectName:"Проект"};
async function panel(project:string|null="p") {
  localStorage.removeItem("imperium.board.mode");
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  const host=document.createElement("div");
  document.body.append(host);
  const root=createRoot(host);
  const send=vi.fn().mockResolvedValue({ok:true});
  const read=vi.fn().mockResolvedValue({cards,ideas:[idea],questions:[{
    runId:"q",runTitle:"Экспорт",projectName:"Проект",waiting:{reason:"result_ready",cardId:null}
  }]});
  const detail=vi.fn().mockImplementation(async()=>({run:{...run,rev:17},stages:[],now:10,cards:cards.map(c=>({...c,what:"Описание из заявки",steps:[{kind:"author",state:"pass",round:2,text:"Отчёт автора"}]}))}));
  const runs=vi.fn().mockResolvedValue([run]);
  const port={cards:read,send,subscribe:()=>()=>{},changes:async()=>({seq:1,runs:[]}),runs,
    pipelines:async()=>({pipelines:[{pipelineId:"d",name:"Разработка",state:"active"}]}),
    run:detail} as unknown as PipelinePort;
  const source=vi.fn();
  await act(async()=>root.render(<Workspace project={project} port={port} useThread={id=>({waits:false,open:()=>source(id)})}/>));
  const click=(label:string)=>act(async()=>{
    const button=Array.from(host.querySelectorAll("button")).find(b=>b.textContent?.trim()===label);
    expect(button,label).toBeDefined();
    button!.click();
  });
  const close=async()=>{await act(async()=>root.unmount());host.remove();};
  const update=async (next:unknown[],ideas:unknown[]=[],questions:unknown[]=[],extra:object={})=>{
    read.mockResolvedValue({cards:next,ideas,questions,...extra});
    await act(async()=>{window.dispatchEvent(new Event("focus"));});
  };
  const pick=(id:string)=>act(async()=>host.querySelector<HTMLButtonElement>('[data-pipe-card="'+id+'"] button')!.click());
  return {host,click,send,read,close,update,pick,detail,runs,source};
}
it("раскладывает карточки по стадиям, отдельно от идей и итогов",async()=>{
  const {host,read,click,close}=await panel();
  const lanes=()=>Array.from(host.querySelectorAll(".ip-lane"));
  const names=()=>lanes().map(e=>e.querySelector("h3")!.firstChild!.textContent);
  try {
    await click("Канбан");
    expectTypeOf<ProjectCard>().not.toHaveProperty("steps");
    expect(read).toHaveBeenCalledWith("p");
    expect(host.textContent).not.toContain("Отчёт автора");
    expect(names()).toEqual(titles);
    expect(lanes().map(e=>Array.from(e.querySelectorAll<HTMLElement>("[data-pipe-card]"),c=>c.dataset.pipeCard))).toEqual([
      [],["0","9"],["1","2"],["3"],["4"],["5"],["6"],["7"],["8"]
    ]);
    expect(lanes()[8]!.textContent).toContain("Экспорт");
    expect(host.querySelectorAll("[draggable=true]")).toHaveLength(1);
    expect(lanes()[2]!.textContent).toContain("Доработка");
    await act(async()=>host.querySelector<HTMLButtonElement>('[data-pipe-card="1"] button')!.click());
    expect(names()).toEqual(titles.slice(1));
    expect(host.querySelector("dialog")?.textContent).toContain("Отчёт автора");
    expect(host.querySelector("dialog")?.textContent).toContain("Задача 1");
  } finally {await close();}
});
it("добавляет идею по Enter и запускает только явной командой",async()=>{
  const {host,click,send,close}=await panel();
  try {
    await click("＋ Идея");
    const input=host.querySelector(".if-bin input")!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,"Поиск");
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await act(async()=>{input.closest("form")!.requestSubmit();});
    expect(send.mock.calls[0][0]).toMatchObject({name:"pipeline.run.create",scope:{project:"p"},
      payload:{start:false,title:"Поиск",text:"Поиск",pipeline_id:"d"}});
    await click("В работу");
    expect(send).toHaveBeenCalledTimes(1);
    await click("В работу");
    expect(send.mock.calls[1][0]).toMatchObject({name:"pipeline.run.start",scope:{campaign:"b"},expectedRev:6});
  } finally {await close();}
});

it("правит идею с показанной ревизией и удаляет только после подтверждения", async () => {
  const {host,click,send,close}=await panel();
  try {
    await click("Сроки");
    const field=host.querySelector("dialog textarea")!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,"Сроки и даты\nВ календаре");
      field.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await click("Сохранить");
    expect(send.mock.calls[0][0]).toEqual({name:"pipeline.run.update",scope:{campaign:"b"},expectedRev:6,
      payload:{title:"Сроки и даты",text:"Сроки и даты\nВ календаре"}});
    await click("Сроки");
    await click("Удалить");
    expect(send).toHaveBeenCalledTimes(1);
    await click("Удалить");
    expect(send.mock.calls[1][0]).toEqual({name:"pipeline.run.delete",scope:{campaign:"b"},expectedRev:6,payload:{}});
  } finally {await close();}
});

it("фильтр заявки отделяет чужой итог, сохраняя идеи проекта", async () => {
  const {host,click,close}=await panel();
  await click("Канбан");
  try {
    const pick=async(label:string)=>{
      await act(async()=>host.querySelector<HTMLElement>(".if-filter summary")!.click());
      await click(label);
    };
    await pick("Экспорт");
    expect(host.querySelectorAll("[data-pipe-card]")).toHaveLength(0);
    expect(host.querySelector(".ip-wait")?.textContent).toContain("Экспорт");
    expect(host.querySelector(".ip-idea")?.textContent).toContain("Сроки");
    await pick("Todo");
    expect(host.querySelectorAll("[data-pipe-card]")).toHaveLength(10);
    expect(host.querySelector('[data-column="8"]')?.textContent).not.toContain("Экспорт");
  } finally {await close();}
});

it("Фокус → Инспектор: читает шаги выбранной карточки и листает стрелками", async()=>{
  localStorage.removeItem("imperium.board.mode");
  const {host,click,close,pick}=await panel();
  try {
    expect(host.querySelectorAll(".if-track")).toHaveLength(5);
    expect(host.querySelector(".if-banner")?.textContent).toContain("Экспорт");
    await click("Инспектор");
    expect(host.querySelector(".if-detail")?.textContent).toContain("Выберите карточку");
    await pick("1");
    expect(host.querySelector(".if-detail")?.textContent).toContain("Отчёт автора");
    expect(host.querySelector(".if-detail")?.textContent).toContain("Описание из заявки");
    const first = host.querySelector(".if-detail h3")?.textContent;
    await act(async()=>{host.querySelector(".if-detail")!.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true}));});
    expect(host.querySelector(".if-detail h3")?.textContent).not.toBe(first);
    expect(localStorage.getItem("imperium.board.mode")).toBe("inspector");
  } finally {await close();localStorage.removeItem("imperium.board.mode");}
});

it("промт остаётся после Esc и отказа, отправляется по ⌘Enter",async()=>{
  const {host,click,send,close}=await panel();
  const field=()=>host.querySelector<HTMLTextAreaElement>(".if-prompt textarea")!;
  const type=(value:string)=>act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field(),value);
    field().dispatchEvent(new Event("input",{bubbles:true}));
  });
  const key=(key:string)=>act(async()=>{field().dispatchEvent(new KeyboardEvent("keydown",{key,metaKey:key==="Enter",bubbles:true}));});
  try {
    await click("В работу");
    await type("я".repeat(8001));
    expect(host.textContent).toContain("8001 / 8000");
    await key("Enter");
    expect(send).not.toHaveBeenCalled();
    await type(" Начни с API ");
    await key("Escape");
    expect(field()).toBeNull();
    await click("В работу");
    expect(field().value).toBe(" Начни с API ");
    send.mockResolvedValueOnce({ok:false,code:"rev_conflict"});
    await key("Enter");
    expect(field().value).toBe(" Начни с API ");
    await click("В работу");
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0].payload).toEqual({prompt:" Начни с API "});
  } finally {await close();}
});

it.each(["result_ready","plan_rejected"])("один вопрос %s на заявку в обоих видах",async reason=>{
  const {host,click,update,close}=await panel(null);
  try{
    await update([{...cards[1],state:"waiting_owner",kind:reason==="result_ready"?"summary":"work"}],[],
      [{runId:"r",projectName:"Мой проект",runTitle:"Todo",waiting:{reason,cardId:null}}]);
    expect(host.querySelector(".if-banner .if-count")?.textContent).toBe("1");
    expect(host.querySelector(".if-banner")?.textContent).toContain("Мой проект");
    await click("Канбан");
    expect(host.querySelector('[data-column="8"] h3 span')?.textContent).toBe("1");
    expect(host.querySelector('[data-column="8"] .ip-wait button')).not.toBeNull();
  }finally{await close();}
});

it.each(["Фокус","Инспектор"])("%s: фокус следует за вопросом, выбор остаётся",async mode=>{
  const {host,click,update,pick,close}=await panel(null);
  try{
    await click(mode);
    await pick("1");
    host.querySelector<HTMLButtonElement>('[data-pipe-card="1"] button')!.focus();
    await update([cards[8],{...cards[1],state:"waiting_owner",waiting:{...cards[8]!.waiting,cardId:"1"}}]);
    expect(document.activeElement?.closest(".if-banner")?.textContent).toContain("Задача 1");
    expect(document.activeElement?.closest(".if-banner")?.textContent).toContain("Проект");
    if(mode==="Инспектор")expect(host.querySelector(".if-detail h3")?.textContent).toBe("Задача 1");
  }finally{await close();}
});

it("исчезнувшая область видна в фильтре и сбрасывается",async()=>{
  const {host,update,click,close}=await panel();
  try{
    await update([{...cards[1],label:"API"}]);
    await act(async()=>host.querySelector<HTMLElement>(".if-area summary")!.click());
    await click("API");
    await update([cards[2]]);
    expect(host.querySelector(".if-area summary")?.textContent).toContain("API · 1");
    expect(host.textContent).toContain("По фильтру ничего нет");
    expect(host.textContent).not.toContain("Заявок пока нет");
    await click("Сбросить");
    expect(host.querySelector(".if-card")?.textContent).toContain("Задача 2");
  }finally{await close();}
});

it("на доске видны место в BB и лимит провайдера",async()=>{
  const {host,update,close}=await panel();
  try{
    await update([cards[9],{...cards[1],heldBy:"Claude Code"}]);
    expect(host.querySelector(".if-rows")?.textContent).toContain("Ждёт свободного места");
    const limit=host.querySelector<HTMLElement>(".if-card .if-limit");
    expect(limit?.textContent).toBe("Лимит Claude");
    expect(limit?.title).toBe("Лимит провайдера Claude Code: новые пуски приостановлены");
  }finally{await close();}
});

it("при новой ревизии идеи владелец видит оба текста и сохраняет свой",async()=>{
  const {host,update,click,send,close}=await panel();
  try{
    await click("Сроки");
    const field=host.querySelector<HTMLTextAreaElement>("dialog textarea")!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,"Моя версия");
      field.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await update(cards,[{...idea,text:"Другой текст",rev:7}]);
    expect(host.querySelector("dialog")?.textContent).toContain("Идея изменилась");
    expect(host.querySelector("dialog")?.textContent).toContain("Другой текст");
    expect(field.value).toBe("Моя версия");
    await click("Сохранить мою");
    expect(send.mock.calls[0][0]).toMatchObject({expectedRev:7,payload:{text:"Моя версия"}});
  }finally{await close();}
});

it.each(["Фокус","Инспектор"])("%s: пауза видна, продолжение относится к заявке",async mode=>{
  const {host,update,click,pick,send,detail,close}=await panel();
  try{
    detail.mockResolvedValue({run:{...run,rev:17,state:"paused"},cards:[],stages:[]});
    await update([{...cards[1],runState:"paused",runRev:17}]);
    await click(mode);
    if(mode==="Инспектор")await pick("1");
    expect(host.querySelector('.if-card [aria-label="Пауза"] svg')).not.toBeNull();
    expect(host.querySelector(".if-card")?.textContent).not.toContain("Пауза");
    if(mode==="Инспектор"){
      expect(host.querySelector(".if-detail em")?.textContent).toContain("Пауза");
      expect(host.querySelector(".if-detail .ip-actions")?.textContent).toContain("Продолжить");
    }
    expect(host.querySelector(".if-card")?.getAttribute("data-paused")).toBe("true");
    const area=host.querySelector(mode==="Инспектор"?".if-detail":".if-main")!;
    await act(async()=>Array.from(area.querySelectorAll("button")).find(b=>b.textContent==="Продолжить")!.click());
    expect(send.mock.calls[0][0]).toMatchObject({name:"pipeline.run.resume",expectedRev:17,scope:{campaign:"r"}});
  }finally{await close();}
});

it("если карточка исчезла без вопроса, фокус получает заголовок её колонки",async()=>{
  const {host,update,close}=await panel();
  try{
    await act(async()=>host.querySelector<HTMLButtonElement>('[data-pipe-card="1"] button')!.focus());
    await update([cards[2]]);
    expect(document.activeElement).toBe(host.querySelector('[data-column="2"] h3'));
  }finally{await close();}
});

it("при отказе по ревизии запрашивает актуальную идею, а ошибку повторного сохранения не прячет",async()=>{
  const {host,click,read,send,close}=await panel();
  try{
    await click("Сроки");
    read.mockResolvedValue({cards,ideas:[{...idea,text:"Сроки коллеги",rev:9}],questions:[]});
    send.mockResolvedValueOnce({ok:false,code:"rev_conflict"});
    await click("Сохранить");
    expect(host.querySelector("dialog")?.textContent).toContain("Сроки коллеги");
    send.mockResolvedValueOnce({ok:false,code:"text_too_large"});
    await click("Сохранить мою");
    expect(host.querySelector('dialog [role="alert"]')).not.toBeNull();
    expect(host.querySelector("dialog textarea")?.textContent).toBe("Сроки");
  }finally{await close();}
});

it("без ревизии в списке сверяет паузу в заявке до продолжения",async()=>{
  const {update,click,send,detail,close}=await panel();
  try{
    await update([{...cards[1],runState:"paused"}]);
    await click("Продолжить");
    expect(detail).toHaveBeenCalledWith("r");
    expect(send).not.toHaveBeenCalled();
    detail.mockResolvedValue({run:{...run,rev:31,state:"paused"},cards:[],stages:[]});
    await click("Продолжить");
    expect(send.mock.calls[0][0]).toMatchObject({name:"pipeline.run.resume",expectedRev:31});
  }finally{await close();}
});

it("пауза приглушает очередь, не меняет готовые карточки и объединяет заявки",async()=>{
  const {host,update,click,send,close}=await panel();
  try{
    await update([0,1,7].map(i=>({...cards[i],runState:"paused",runRev:12})).concat(
      [{...cards[2],runId:"z",runTitle:"Почта",runState:"paused",runRev:19}]));
    const row=(id:string)=>host.querySelector('[data-pipe-card="'+id+'"]')!;
    expect(row("0").textContent).toBe("Задача 0");
    expect(row("0").getAttribute("data-paused")).toBe("true");
    expect(row("7").textContent).toBe("Задача 7");
    expect(row("7").getAttribute("data-paused")).not.toBe("true");
    expect(host.querySelectorAll(".if-pauses")).toHaveLength(1);
    expect(host.querySelectorAll(".if-pauses .if-pause-row")).toHaveLength(1);
    await act(async()=>host.querySelector<HTMLButtonElement>(".if-pauses [aria-expanded=false]")!.click());
    const rows=host.querySelectorAll(".if-pauses .if-pause-row");
    expect(rows).toHaveLength(2);
    expect(rows[1]!.textContent).toContain("Почта");
    await act(async()=>rows[1]!.querySelector<HTMLButtonElement>("button")!.click());
    expect(send.mock.calls[0][0]).toMatchObject({scope:{campaign:"z"},expectedRev:19});
    await click("Канбан");
    expect(row("7").textContent).not.toContain("Пауза");
    expect(row("0").textContent).not.toContain("Пауза");
  }finally{await close();}
});

it.each(["Фокус","Инспектор"])("%s: после снятия вопроса фокус возвращается к карточке",async mode=>{
  const {host,click,update,close}=await panel();
  try{
    await click(mode);
    await update([cards[8]]);
    host.querySelector<HTMLButtonElement>('[data-answer-for="8"]')!.focus();
    await update([{...cards[8],state:"work",waiting:null}]);
    expect(document.activeElement).toBe(host.querySelector('[data-pipe-card="8"] button'));
  }finally{await close();}
});

it("вопрос заявки и её пауза остаются при фильтре другой области",async()=>{
  const {host,update,click,close}=await panel();
  try{
    await update([{...cards[1],label:"API"},{...cards[2],runId:"z",runTitle:"Сайт",runState:"paused",label:"UI"}],[],
      [{runId:"q",runTitle:"Почта",waiting:{reason:"limit_time",cardId:null}}]);
    await act(async()=>host.querySelector<HTMLElement>(".if-area summary")!.click());
    await click("API");
    expect(host.querySelector(".if-banner")?.textContent).toContain("Почта");
    expect(host.querySelector(".if-pauses")?.textContent).toContain("Сайт");
  }finally{await close();}
});

it("Канбан продолжает заявку без карточек и отмечает паузу в очереди значком",async()=>{
  const {host,update,click,close,runs,detail,send}=await panel();
  try{
    await update([],[],[],{paused:[{runId:"r",runTitle:"Todo",projectName:"Проект",projectId:"p",rev:23}]});
    expect(runs).not.toHaveBeenCalled();
    await click("Канбан");
    expect(host.querySelector(".if-pauses")?.textContent).toContain("Todo");
    expect(host.querySelector(".if-pauses small")).toBeNull();
    expect(host.textContent).not.toContain("Заявок пока нет");
    await click("Продолжить");
    expect(detail).not.toHaveBeenCalled();
    expect(send.mock.calls[0][0]).toMatchObject({name:"pipeline.run.resume",scope:{campaign:"r"},expectedRev:23});
    await update([{...cards[0],runState:"paused"}]);
    expect(host.querySelector('[data-pipe-card="0"] [aria-label="Пауза"]')).not.toBeNull();
    await click("Фокус");
    expect(host.querySelector('[data-pipe-card="0"] [aria-label="Пауза"]')).not.toBeNull();
  }finally{await close();}
});

it.each(["Фокус","Инспектор","Канбан"])("%s показывает общее число готовых при выдаче последних 50",async mode=>{
  const {host,update,click,close}=await panel();
  try {
    await update(Array.from({length:50},(_,i)=>({...cards[7],cardId:"done"+i,runState:"done"})),[],[],{doneTotal:83,paused:[]});
    await click(mode);
    expect(host.querySelector('[data-column="7"] .if-count, [data-column="7"] h3 span')?.textContent).toBe("83");
    if(mode==="Канбан")expect(host.querySelector('option[value="7"]')?.textContent).toBe("Готово · 83");
  }finally{await close();}
});

it("промт из 8000 знаков можно отправить и исправить после отказа сервера",async()=>{
  const {host,click,send,close}=await panel();
  try {
    await click("В работу");
    const prompt="🟢".repeat(8000);
    const field=host.querySelector<HTMLTextAreaElement>(".if-prompt textarea")!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,prompt);
      field.dispatchEvent(new Event("input",{bubbles:true}));
    });
    expect(host.textContent).toContain("8000 / 8000");
    send.mockResolvedValueOnce({ok:false,code:"invalid_input"});
    await click("В работу");
    expect(send.mock.calls[0][0].payload).toEqual({prompt});
    expect(host.querySelector(".if-prompt textarea")).toBe(field);
    expect(field.value).toBe(prompt);
    expect(host.textContent).toContain("Проверьте введённые данные");
  }finally{await close();}
});

it.each(["Фокус","Инспектор","Канбан"])("%s: места в BB ждут на своей стадии, кроме первого пуска автора",async mode=>{
  const {host,click,update,close}=await panel();
  try {
    await update([1,2,4,5].map(i=>({...cards[i],waitingForSlot:true,startedAt:100,round:i===2?2:1})));
    await click(mode);
    const column=(id:string)=>host.querySelector('[data-pipe-card="'+id+'"]')?.closest("[data-column]")?.getAttribute("data-column");
    expect([column("1"),column("2"),column("4"),column("5")]).toEqual(["1","2","4","5"]);
    for(const id of ["1","2","4","5"]) {
      expect(host.querySelector('[data-pipe-card="'+id+'"]')?.textContent).toContain("Ждёт свободного места");
    }
    await update([1,2,4,5].map(i=>({...cards[i],waitingForSlot:false,startedAt:100,round:i===2?2:1})));
    expect([column("1"),column("2"),column("4"),column("5")]).toEqual(["2","2","4","5"]);
  }finally{await close();}
});

const chatIdea={...idea,source:"chat",thread:{threadId:"chat-42",nodeId:"local"},text:"Сроки\nПокажи все даты, включая выходные."};
it("помечает идею из командной строки и не предлагает ссылку на тред",async()=>{
  const {host,click,update,close}=await panel();
  try {
    await update([], [{...idea,source:"cli",thread:null}]);
    expect(host.querySelector(".ip-idea, .ip-line")?.textContent).toContain("Из командной строки");
    await click("В работу");
    expect(host.querySelector(".if-prompt")?.textContent).toContain("Из командной строки");
    expect(host.querySelector(".if-prompt")?.textContent).not.toContain("Открыть исходный тред");
  }finally{await close();}
});

it.each(["Фокус","Канбан","Инспектор","Список заявок"])("%s показывает полное поручение и открывает источник до запуска",async mode=>{
  const {host,click,update,send,close,detail,runs,source}=await panel();
  try {
    const row={...run,...chatIdea,state:"backlog",now:{kind:"planned"}};
    runs.mockResolvedValue([{...row,text:undefined,rev:undefined}]);
    detail.mockResolvedValue({run:row,cards:[],stages:[]});
    await update([], [chatIdea]);
    await click(mode);
    expect(host.querySelector(".ip-idea, .ip-line")?.textContent).toContain("Из чата");
    await click("В работу");
    expect(host.querySelector(".if-prompt .if-request")?.textContent).toBe(chatIdea.text);
    await click("Открыть исходный тред");
    expect(source).toHaveBeenCalledWith("chat-42");
    expect(send).not.toHaveBeenCalled();
    await click("В работу");
    expect(send.mock.calls[0][0]).toMatchObject({name:"pipeline.run.start",expectedRev:6,scope:{campaign:"b"}});
  }finally{await close();}
});

it("чужая правка перед запуском требует нового нажатия и сохраняет промт",async()=>{
  const {host,click,update,send,close}=await panel();
  try {
    await click("В работу");
    const field=host.querySelector<HTMLTextAreaElement>(".if-prompt textarea")!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,"Начать с API");
      field.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await update([], [{...idea,text:"Другой текст",rev:9}]);
    await click("В работу");
    expect(send).not.toHaveBeenCalled();
    expect(host.querySelector(".if-request")?.textContent).toBe("Другой текст");
    expect(host.querySelector(".if-prompt")?.textContent).toContain("Заявка изменилась");
    expect(field.value).toBe("Начать с API");
    await click("В работу");
    expect(send.mock.calls[0][0]).toMatchObject({expectedRev:9,payload:{prompt:"Начать с API"}});
  }finally{await close();}
});

it("список не запускает идею без чтения текста, после сбоя можно повторить",async()=>{
  const {host,click,send,close,detail,runs}=await panel();
  try{
    const row={...run,...chatIdea,state:"backlog",now:{kind:"planned"}};
    runs.mockResolvedValue([row]);
    detail.mockRejectedValueOnce(Error("offline")).mockResolvedValue({run:row});
    await click("Список заявок");
    await click("В работу");
    expect(host.querySelector(".if-prompt [role=alert]")).not.toBeNull();
    expect(host.querySelector(".if-prompt .ip-primary")).toBeNull();
    await click("Повторить");
    expect(host.querySelector(".if-request")?.textContent).toBe(chatIdea.text);
    expect(send).not.toHaveBeenCalled();
  }finally{await close();}
});

it.each(["Фокус","Инспектор","Канбан"])("%s: закрытый главный тред даёт одну паузу с продолжением",async mode=>{
  const {host,click,update,close,send,detail}=await panel();
  try{
    const row={runId:"r",projectId:"p",projectName:"Проект",runTitle:"Todo",rev:32};
    const waiting={reason:"main_thread_closed",cardId:null,since:10,params:{},actions:["resume","stop"]};
    await update([],[],[{...row,waiting}],{paused:[row]});
    await click(mode);
    expect(host.querySelector(".if-pauses")?.textContent).toContain("Главный тред закрыт");
    expect(host.querySelector(".if-pauses small")?.textContent).toBe("Работа продолжится от последних коммитов; незакоммиченное исполнителей не сохранилось");
    expect(host.querySelector(".if-banner,.ip-wait")).toBeNull();
    await click("Продолжить");
    expect(detail).not.toHaveBeenCalled();
    expect(send.mock.calls).toHaveLength(1);
    expect(send.mock.calls[0][0]).toEqual({name:"pipeline.run.resume",scope:{campaign:"r"},expectedRev:32,payload:{}});
  }finally{await close();}
});

it("Канбан показывает значки стадий и только ненулевой счётчик вопросов в шапке",async()=>{
  const {host,click,update,close}=await panel();
  try {
    await click("Канбан");
    expect(host.querySelector(".ip-switch button")?.textContent).toBe("Ждёт ответа · 2");
    await update([]);
    expect(host.querySelector(".ip-switch button")).toBeNull();
    expect(Array.from(host.querySelectorAll(".ip-lane h3 svg"),icon=>icon.getAttribute("data-state"))).toEqual([
      "idea","queue","work","commands","review","test","merging","accepted","waiting_owner",
    ]);
  } finally { await close(); }
});

it("смена вида не отмечает обновление всех карточек, Канбан показывает область и различает заявки",async()=>{
  const {host,click,update,close}=await panel(null);
  try {
    await click("Канбан");
    expect(host.querySelectorAll("[data-fresh]")).toHaveLength(0);
    const card={...cards[1],label:"Бэкенд"};
    await update([card]);
    const ticket=()=>host.querySelector('[data-pipe-card="1"]')!;
    expect(ticket().querySelector("small")?.textContent).toBe("Бэкенд");
    expect(ticket().querySelector("small svg")?.getAttribute("data-state")).toBe("backend");
    expect(ticket().textContent).not.toContain("Todo");
    await update([card,{...cards[3],runId:"other",runTitle:"Витрина"}]);
    expect(ticket().textContent).toContain("Проект · Todo");
    await click("Инспектор");
    await click("Канбан");
    expect(host.querySelectorAll("[data-fresh]")).toHaveLength(0);
  } finally {await close();}
});

it("Инспектор разделяет текст команды, доступный итог и вывод",async()=>{
  const {host,click,pick,detail,close}=await panel();
  try {
    detail.mockResolvedValue({cards:[{...cards[1],steps:[{kind:"commands",round:1,state:"fail",commands:[
      {command:"go test ./...",exitCode:0,durationMs:12,tail:"ok"},
      {command:"npm run lint",exitCode:2,durationMs:56,tail:"ошибка"},
    ]}]}]});
    await click("Инспектор");
    await pick("1");
    const rows=Array.from(host.querySelectorAll(".if-detail details"));
    expect(rows.map(r=>r.querySelector("summary code")?.textContent)).toEqual(["go test ./...","npm run lint"]);
    expect(rows.map(r=>r.querySelector("summary [role=img]")?.getAttribute("aria-label"))).toEqual(["Код выхода 0","Код выхода 2"]);
    expect(rows.map(r=>r.querySelector("pre")?.textContent)).toEqual(["ok","ошибка"]);
  } finally {await close();}
});

it("черновик раскрытого вопроса не переходит в карточку другой заявки", async () => {
  const { host, update, close, send } = await panel(null);
  const a = { ...cards[8], cardId: "a", runId: "r", waiting: { ...cards[8]!.waiting, cardId: "a", since: 20 } };
  const b = { ...a, cardId: "b", runId: "other", waiting: { ...a.waiting, cardId: "b" } };
  const input = () => host.querySelector<HTMLTextAreaElement>(".ip-question textarea")!;
  const open = (id: string) => act(async () => host.querySelector<HTMLButtonElement>(`[data-answer-for=${id}]`)!.click());
  try {
    await update([a,b]);
    await open("a");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input(), "Только для первой заявки");
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => host.querySelector<HTMLButtonElement>(".if-banner button[aria-expanded]")!.click());
    await open("b");
    expect(input().value).toBe("");
    expect(host.querySelector<HTMLButtonElement>(".ip-question button.ip-primary")?.disabled).toBe(true);
    await open("a");
    expect(input().value).toBe("Только для первой заявки");
    expect(send).not.toHaveBeenCalled();
  } finally { await close(); }
});

it("фильтрует идеи ревью, открывает источник и убирает только выбранные записи", async () => {
  const { host, read, click, send, close, detail } = await panel();
  try {
    read.mockResolvedValue({ cards, ideas: [idea,
      { ...idea, runId: "review-a", source: "review", title: "Первая находка", review: { runId: "r", cardId: "1" } },
      { ...idea, runId: "review-b", source: "review", title: "Вторая находка", rev: 8 },
    ], questions: [] });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await click("Канбан");
    const source = host.querySelector<HTMLSelectElement>('[aria-label="Источник идей"]')!;
    await act(async () => { source.value = "review"; source.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(host.textContent).not.toContain("Сроки");
    expect(host.textContent).toContain("Первая находка");
    expect(host.textContent).toContain("Вторая находка");
    await act(async () => {
      host.querySelector<HTMLInputElement>('[aria-label="Выбрать находку «Первая находка»"]')!.click();
      host.querySelector<HTMLInputElement>('[aria-label="Выбрать находку «Вторая находка»"]')!.click();
    });
    await click("Убрать выбранные");
    await act(async () => Array.from(host.querySelectorAll<HTMLButtonElement>("dialog button")).find(b => b.textContent === "Убрать выбранные")!.click());
    expect(send.mock.calls.map(call => call[0])).toEqual([{ name: "pipeline.run.delete.selected", scope: {}, payload: { items: [
      { campaign: "review-a", rev: 6 }, { campaign: "review-b", rev: 8 },
    ] } }]);
    await click("Открыть карточку ревью");
    expect(detail).toHaveBeenCalledWith("r");
  } finally { await close(); }
});

it("показывает предупреждение и необязательный совет до запуска находки", async () => {
  const { host, read, click, send, close } = await panel();
  try {
    read.mockResolvedValue({ cards, ideas: [{ ...idea, source: "review", reference: "Попробовать отложенную запись." }], questions: [] });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await click("Канбан");
    await act(async () => host.querySelector<HTMLButtonElement>(".if-start")!.click());
    expect(host.querySelector(".if-prompt")?.textContent).toContain("Находка ревью. Проверь её по коду; совет по исправлению необязателен.");
    expect(host.querySelector(".if-prompt details")?.textContent).toContain("Попробовать отложенную запись.");
    expect(send).toHaveBeenCalledTimes(0);
  } finally { await close(); }
});
