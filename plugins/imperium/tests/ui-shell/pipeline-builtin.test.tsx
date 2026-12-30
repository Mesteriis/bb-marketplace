// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { RunCreation, Workspace } from "../../src/ui/pipeline/workspace.tsx";
import { Pipelines } from "../../src/ui/pipelines/list.tsx";
import { pipelinePort } from "../../src/ui/rpc/pipeline-port.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
function fixture() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const click = async (label: string) => act(async () => {
    Array.from(host.querySelectorAll("button")).find(b => b.textContent?.includes(label))!.click();
  });
  return { host, root, click, async close() { await act(async () => root.unmount()); host.remove(); } };
}

it("обе причины отсутствия показаны по именам в списке и при создании", async () => {
  const { host, root, click, close } = fixture();
  const catalog = { pipelines: [], builtin: { reason: "catalog_unavailable", missing: [] }, builtinGaps: [
    { pipelineId: "development", reason: "catalog_unavailable", missing: [] },
    { pipelineId: "new-project", reason: "storage_unavailable", missing: [] },
  ] };
  const port = pipelinePort({ call: async (method) => ({ ok: true, value: method === "view.pipelines" ? catalog :
    method === "view.changes" ? { seq: 1, runs: [] } : { runs: [] } }) }, {} as never);
  const notices = () => Array.from(host.querySelectorAll("p[role=status]")).map((item) => item.textContent).filter((line) => line?.includes("Конвейер"));
  const expected = [
    "Конвейер «Разработка» недоступен. Не удалось получить каталог моделей.",
    "Конвейер «Новый проект» недоступен. Хранилище не записало конвейер.",
  ];
  try {
    await act(async () => root.render(<Pipelines active port={port} roster={{ roles: async () => [], models: async () => [] }} />));
    expect(notices()).toEqual(expected);
    await act(async () => root.render(<Workspace project={null} port={port} />));
    await click("Создать заявку");
    expect(notices()).toEqual(expected);
  } finally { await close(); }
});

it.each([
  ["model_unavailable", ["sonnet","haiku"], "Sonnet, Haiku"],
  ["rights_outside_template", ["check.run"], "Запускать проверку"],
  ["catalog_unavailable", [], "Не удалось получить каталог моделей"],
] as const)("explains %s in the editor and creation dialog", async (reason, missing, message) => {
  const { host,root,click,close } = fixture();
  const catalog = { pipelines:[], builtin:{reason,missing} };
  const port = pipelinePort({call:async (method) => ({ok:true,value:method==="view.pipelines" ? catalog :
    method==="view.changes" ? {seq:1,runs:[]} : {runs:[]}})}, {} as never);
  const roster = {roles:async()=>[],models:async()=>reason==="catalog_unavailable" ? null : []};
  try {
    await act(async () => root.render(<Pipelines active port={port} roster={roster} />));
    expect(host.textContent).toContain(message);
    await act(async () => root.render(<Workspace project={null} port={port} />));
    await click("Создать заявку");
    expect(host.querySelector("dialog")?.textContent).toContain(message);
    expect(host.querySelector("dialog")?.textContent).toContain("Разработка");
  } finally { await close(); }
});

it("uses the server count including backlog when no runs are active", async () => {
  const { host,root,click,close } = fixture();
  const row = {pipelineId:"d", name:"Разработка",version:1,stageCount:0,activeRuns:0,state:"active"};
  const port = {
    pipelines:async()=>({pipelines:[row],builtin:null}),
    pipeline:async()=>({...row,versions:[1],stages:[],limits:{cards:10,runHours:8}}),
    send:vi.fn().mockResolvedValue({ok:false, code:"pipeline_has_runs",params:{runs:2}}),
  };
  try {
    await act(async () => root.render(<Pipelines active port={port as never} roster={{roles:async()=>[],models:async()=>[]}} />));
    await click("В архив");
    await act(async () => host.querySelector<HTMLButtonElement>("dialog [data-part=actions] button:last-child")!.click());
    expect(host.querySelector("dialog [role=alert]")?.textContent).toContain("Незавершённых заявок с учётом бэклога — 2");
  } finally { await close(); }
});

it("keeps the typed request when a catalog refresh fails", async () => {
  const {host,root,click,close} = fixture();
  const catalog = { pipelines:[{pipelineId:"d",name:"Разработка",version:1,state:"active"}], builtin:null };
  let signal = () => {};
  const port = {
    subscribe(fn:()=>void) { signal=fn; return () => {}; },
    changes:async()=>({seq:2,runs:[],pipelines:true,list:false}),
    runs:async()=>[],
    pipelines:vi.fn().mockResolvedValueOnce(catalog).mockRejectedValueOnce(Error()).mockResolvedValue(catalog),
  };
  try {
    await act(async () => root.render(<Workspace project={null} port={port as never}/>));
    await click("Создать заявку");
    const field = host.querySelector("dialog textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,"Моя заявка");
      field.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await act(async () => signal());
    expect(host.querySelector<HTMLTextAreaElement>("dialog textarea")?.value).toBe("Моя заявка");
    await act(async () => Array.from(host.querySelectorAll<HTMLButtonElement>("dialog button")).find(b=>b.textContent==="Повторить")!.click());
    expect(host.querySelector<HTMLTextAreaElement>("dialog textarea")?.value).toBe("Моя заявка");
  } finally { await close(); }
});

it("distinguishes an unanswered request, a failed connection and an empty catalog in the header dialog", async () => {
  const { host, root, close } = fixture();
  let reject!: () => void;
  const port = {
    subscribe: () => () => {},
    changes: vi.fn().mockReturnValueOnce(new Promise((_, fail) => { reject = fail; })).mockResolvedValue({ seq: 1 }),
    runs: async () => [],
    pipelines: async () => ({ pipelines: [], builtin: null }),
  };
  const render = (n: number) => act(async () => root.render(
    <RunCreation.Provider value={n}><Workspace project={null} port={port as never} /></RunCreation.Provider>
  ));
  try {
    await render(0);
    await render(1);
    const dialog = () => host.querySelector("dialog")!;
    expect(dialog().textContent).toContain("Загрузка…");
    expect(dialog().textContent).not.toContain("Нет доступных конвейеров");
    await act(async () => reject());
    expect(dialog().textContent).toContain("Сервер не отвечает");
    expect(dialog().textContent).not.toContain("Нет доступных конвейеров");
    await act(async () => Array.from(dialog().querySelectorAll("button")).find(b => b.textContent === "Повторить")!.click());
    expect(dialog().textContent).toContain("Нет доступных конвейеров");
  } finally { await close(); }
});

it.each(["Отмена", "Escape"])("confirms before discarding request text via %s", async (action) => {
  const { host, root, close, click } = fixture();
  const port = { subscribe: () => () => {}, changes: async () => ({seq:1}), runs: async () => [],
    pipelines: async () => ({pipelines:[],builtin:null}) };
  try {
    await act(async () => root.render(<Workspace project={null} port={port as never} />));
    await click("Создать заявку");
    const field = host.querySelector("dialog textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,"Моя заявка");
      field.dispatchEvent(new Event("input",{bubbles:true}));
    });
    const cancel = async () => {
      if (action === "Отмена") await click(action);
      else await act(async () => { host.querySelector("dialog")!.dispatchEvent(new Event("cancel",{cancelable:true})); });
    };
    await cancel();
    expect(host.querySelector('dialog[aria-label="Отменить изменения?"]')).not.toBeNull();
    await click("Продолжить");
    expect(host.querySelector<HTMLTextAreaElement>("dialog textarea")?.value).toBe("Моя заявка");
    await cancel();
    await click("Подтвердить");
    expect(host.querySelector("dialog")).toBeNull();
  } finally { await close(); }
});

it("у знакомства кнопки копирования и смены состава недоступны, названия редактируются", async () => {
  const { host, root, close } = fixture();
  const row = { pipelineId: "existing-project", name: "Знакомство с проектом", version: 1, stageCount: 6, activeRuns: 0, state: "active" };
  const port = {
    pipelines: async () => ({ pipelines: [row], builtin: null }),
    pipeline: async () => ({ ...row, versions: [1], stages: [{
      key: "ex-split", title: "Разметка", kind: "plan", roles: [], verify: [], produces: "docs/imperium/{run}/plan.json",
      permissionMode: "accept-edits", parallel: 4, returns: 2, cardMinutes: 30, waitOwner: false,
    }], limits: { cards: 170, runHours: 24 } }),
  };
  try {
    await act(async () => root.render(<Pipelines active port={port as never} roster={{ roles: async () => [], models: async () => [] }} />));
    const copy = Array.from(host.querySelectorAll("button")).find(button => button.textContent === "Копировать");
    expect(copy?.disabled).toBe(true);
    expect(host.textContent).toContain("Состав стадий знакомства закреплён. Копирование недоступно.");
    expect(host.querySelector<HTMLSelectElement>("fieldset select")?.disabled).toBe(true);
    expect(host.querySelector<HTMLInputElement>('input[value="Разметка"]')?.disabled).toBe(false);
  } finally { await close(); }
});
