// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { definitionCommand, problemOf } from "../../src/ui/pipelines/definition.ts";
import { Manage } from "../../src/ui/pipeline/manage-menu.tsx";
import type { Definition, Snapshot } from "../../src/ui/pipeline/port.ts";

const role = { roleId: "go", roleTitle: "Автор", model: { providerId: "claude-code", modelId: "a" } };
const def: Definition = {
  pipelineId: "d",
  state: "active",
  name: "Разработка",
  version: 3,
  versions: [1, 2, 3],
  limits: { cards: 25, runHours: 8 },
  stages: [
    {
      kind: "agent",
      title: "Код",
      key: "dev",
      roles: [role],
      permissionMode: "full",
      parallel: 2,
      returns: 3,
      waitOwner: false,
      cardMinutes: 20,
      produces: null,
      verify: [],
    },
  ],
};
it("saves against the displayed revision, without display labels", () => {
  expect(definitionCommand(def)).toEqual({
    name: "pipeline.save",
    scope: {},
    payload: {
      pipeline_id: "d",
      base_version: 3,
      name: "Разработка",
      limits: { cards: 25, run_hours: 8 },
      stages: [
        {
          kind: "agent",
          title: "Код",
          key: "dev",
          roles: [{ role_id: "go", model: { provider_id: "claude-code", model_id: "a" } }],
          permission_mode: "full",
          parallel: 2,
          returns: 3,
          wait_owner: false,
          card_minutes: 20,
          produces: null,
          verify: [],
        },
      ],
    },
  });
});
it("редактор передаёт режим выбора только у стадии владельца", () => {
  const stage = { ...def.stages[0]!, decision: "new-project" as const };
  const payload = definitionCommand({ ...def, stages: [stage, { ...stage, kind: "owner", key: "choice" }] }).payload as
    { stages: Record<string, unknown>[] };
  expect(payload.stages[0]).not.toHaveProperty("decision");
  expect(payload.stages[1]).toHaveProperty("decision", "new-project");
});
it("настройку приёмщика передаёт на сохранение новой версии от показанной", () => {
  const live = { roleId: "imperium-acceptor", roleTitle: "Приёмщик", model: { providerId: "claude-code", modelId: "haiku" }, returns: 2, cardMinutes: 30 };
  const owner = { ...def.stages[0]!, kind: "owner" as const, key: "acceptance", live };
  expect(definitionCommand({ ...def, version: 4, stages: [...def.stages, owner] })).toMatchObject({ name: "pipeline.save", payload: {
    pipeline_id: "d", base_version: 4, stages: [{ kind: "agent" }, { kind: "owner", live: {
      role_id: "imperium-acceptor", model: { provider_id: "claude-code", model_id: "haiku" }, returns: 2, card_minutes: 30,
    } }],
  } });
});
it("explains the same model at the verifier field", () => {
  expect(problemOf({ ...def.stages[0], verify: [{ kind: "agent", ...role, roleId: "review" }] })).toBe(
    "Выберите для проверки другую модель",
  );
});
it("ручной ответ на опрос отправляется вместе с ревизией заявки", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const send = vi.fn(async () => true);
  const data = { run: { runId: "r", rev: 5, stageKey: "question", state: "waiting_owner",
    waiting: { reason: "stage_ready", params: { stageKey: "question", questionsPath: "docs/r/questions.md" } } }, stages: [] } as unknown as Snapshot;
  try {
    await act(async () => root.render(<Manage data={data} send={send} busy={false} allowed={["resume"]} />));
    const note = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, "Только офлайн");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => host.querySelector("button")!.click());
    expect(send.mock.calls).toEqual([[{ name: "pipeline.run.resume", scope: { campaign: "r" }, expectedRev: 5, payload: { note: "Только офлайн" } }]]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
it("only offers reached stages and never submits a note against a later revision", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const send = vi.fn();
  const data = {
    run: { runId: "r", stageKey: "dev", state: "running", rev: 5 },
    stages: [
      { key: "design", title: "Архитектура", state: "done" },
      { key: "dev", title: "Код", state: "current" },
      { key: "end", title: "Итог", state: "ahead" },
    ],
  } as Snapshot;
  const render = async (rev: number) =>
    act(async () => root.render(<Manage data={{ ...data, run: { ...data.run, rev } }} send={send} busy={false} />));
  try {
    await render(5);
    const button = () => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Повторить стадию")!;
    await act(async () => button().click());
    expect(Array.from(host.querySelectorAll("option")).map((o) => o.textContent)).toEqual(["Архитектура", "Код"]);
    const note = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, "Проверить API");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await render(6);
    expect(host.querySelector("textarea")?.value).toBe("Проверить API");
    expect(host.querySelector("dialog")?.textContent).toContain("Заявка обновилась");
    expect(host.querySelector<HTMLButtonElement>("dialog [data-part=actions] button:last-child")!.disabled).toBe(true);
    expect(send).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
it("moves command checks in the same list as reviewers", async () => {
  const { StageForm } = await import("../../src/ui/pipelines/stage-form.tsx");
  const host = document.createElement("div"),
    root = createRoot(host),
    set = vi.fn();
  const review = { ...role, kind: "agent" as const };
  try {
    await act(async () =>
      root.render(
        <StageForm
          options={{ roles: [], models: [] }}
          set={set}
          s={{ ...def.stages[0], kind: "fanout", verify: [review, { kind: "commands" }] }}
        />,
      ),
    );
    const up = host.querySelector<HTMLButtonElement>('[aria-label="Выше · 2"]');
    expect(up).not.toBeNull();
    up!.click();
    expect(set).toHaveBeenCalledWith({ verify: [{ kind: "commands" }, review] });
  } finally {
    await act(async () => root.unmount());
  }
});
it("links invalid fields to the right stage and protects unsaved work on exit", async () => {
  const { Pipelines } = await import("../../src/ui/pipelines/list.tsx");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let version = 3;
  const port = {
    pipelines: async () => ({pipelines:[{ ...def, version, activeRuns: 0, stageCount: 1 }],builtin:null}),
    pipeline: async () => ({ ...def, version, versions: [3, 4] }),
    send: vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        code: "pipeline_invalid",
        params: { issues: [{ stage_key: "dev", field: "parallel", code: "parallel_range" }, {stage_key:"dev",field:"roles[0].model",code:"model_unknown"}] },
      })
      .mockResolvedValueOnce({ ok: false, code: "version_conflict" }),
  };
  const roster = { models: async () => [role.model], roles: async () => [] };
  const button = (str: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === str)!;
  try {
    const guard = {current:null as null | ((leave:()=>void)=>void)};
    const leave = vi.fn();
    await act(async () => root.render(<Pipelines beforeLeave={guard} active port={port as never} roster={roster} />));
    expect(Array.from(host.querySelectorAll<HTMLInputElement>("input[type=number]"), n => [n.min,n.max]))
      .toEqual([["1","500"],["1","168"],["1","20"],["0","10"],["1","1440"],["1","100000"],["1","10000000"]]);
    const title = host.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(title, "Правка");
      title.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Сохранить версию 4").click());
    expect(host.querySelector(".ip-side label:has(input[type=number]) [role=alert]")?.textContent).toContain("одновременных");
    await act(async () => guard.current!(leave));
    expect(host.textContent).toContain("Отменить изменения?");
    await act(async () => host.querySelector<HTMLButtonElement>("dialog [data-part=actions] button")!.click());
    expect(leave).not.toHaveBeenCalled();
    expect(title.value).toBe("Правка");
    expect(host.querySelector(".ip-assign label:nth-child(2) [role=alert]")?.textContent).toBe("Выберите доступную модель");
    const exit = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(exit);
    expect(exit.defaultPrevented).toBe(true);
    await act(async () => button("Сохранить версию 4").click());
    version = 4;
    await act(async () => button("Отмена").click());
    expect(host.textContent).toContain("Отменить изменения?");
    await act(async () => host.querySelector<HTMLButtonElement>("dialog [data-part=actions] button:last-child")!.click());
    expect(button("Сохранить версию 5").disabled).toBe(false);
    expect(leave).not.toHaveBeenCalled();
    expect(guard.current).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
it("keeps the single task recovery screen separate from the pipeline board", async () => {
  const { SectionTabs } = await import("../../src/ui/shell/section-tabs.tsx");
  const { shellT } = await import("../../src/ui/shell/i18n.ts");
  const host = document.createElement("div");
  const root = createRoot(host);
  const onSection = vi.fn();
  try {
    await act(async () =>
      root.render(<SectionTabs pipelines section="board" t={shellT} onSection={onSection} onPress={() => {}} />),
    );
    const single = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Отдельные задачи");
    expect(single).toBeDefined();
    single!.click();
    expect(onSection).toHaveBeenCalledWith("single");
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps a failed detail visible when the list finishes later on retry", async () => {
  const { Pipelines } = await import("../../src/ui/pipelines/list.tsx");
  const host = document.createElement("div");
  const root = createRoot(host);
  const pipeline = vi.fn().mockRejectedValue(Error());
  const port = { pipeline, pipelines: async () => { await Promise.resolve(); return {pipelines:[def],builtin:null}; } };
  const roster = { models: async () => [role.model], roles: async () => [] };
  try {
    await act(async () => root.render(<Pipelines active port={port as never} roster={roster} />));
    await act(async () => host.querySelector<HTMLButtonElement>("[role=alert] button")!.click());
    expect(pipeline).toHaveBeenCalledTimes(2);
    expect(host.querySelector("[role=alert]")?.textContent).toContain("Повторить чтение");
  } finally {
    await act(async () => root.unmount());
  }
});

it("enforces inclusive stage limits", () => {
  const stage = def.stages[0];
  expect(problemOf({...stage,parallel:20,returns:10,cardMinutes:1440})).toBeUndefined();
  expect(problemOf({...stage,parallel:1,returns:0,cardMinutes:1})).toBeUndefined();
  for (const change of [{parallel:21},{returns:11},{cardMinutes:1441},{parallel:0},{returns:-1},{cardMinutes:0}])
    expect(problemOf({...stage,...change})).toBeTruthy();
});

it("пределы области сохраняются в версии, пути проверяются", () => {
  const changeBudget = { maxFiles: 8, maxLines: 350, protectedPaths: ["src/Охрана/", ""] };
  const stage = { ...def.stages[0], changeBudget };
  expect(problemOf(stage)).toBeUndefined();
  expect(definitionCommand({ ...def, stages: [stage] }).payload).toMatchObject({
    stages: [{ change_budget: { maxFiles: 8, maxLines: 350, protectedPaths: ["src/Охрана/"] } }],
  });
  expect(problemOf({ ...stage, changeBudget: { ...changeBudget, protectedPaths: ["../x"] } }))
    .toBe("Укажите файл или каталог без звёздочек.");
});

it.each(["src/**", "C:/private", " src", "src ", "a\u2028b", "a\u2029b", "a\u0085b"])(
  "редактор отвергает недопустимый защищённый путь %j", (path) => {
    expect(problemOf({ ...def.stages[0], changeBudget: { maxFiles: 16, maxLines: 900, protectedPaths: [path] } }))
      .toBe("Укажите файл или каталог без звёздочек.");
  },
);

it("качество включается перед ревью, пределы сохраняются в формате команды", async () => {
  const { StageForm } = await import("../../src/ui/pipelines/stage-form.tsx");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const stage = {...def.stages[0], verify:[{kind:"agent" as const,...role}]};
  const render = () => act(async () => root.render(<StageForm s={stage} options={{roles:[],models:[]}}
    set={patch=>Object.assign(stage,patch)}/>));
  const toggle = () => Array.from(host.querySelectorAll("label")).find(l=>l.textContent?.includes("Проверять качество кода"))!.querySelector("input")!;
  try {
    await render();
    await act(async()=>toggle().click());
    await render();
    expect(host.textContent).toContain("Go · Сложность");
    expect(definitionCommand({...def,stages:[stage]}).payload).toMatchObject({stages:[{verify:[
      {kind:"quality",mode:"no-regression",limits:{complexity:10,function_lines:80,file_lines:600},by_language:{go:{complexity:15}}},
      {kind:"agent"}
    ]}]});
    await act(async()=>toggle().click());
    expect(stage.verify).toEqual([{kind:"agent",...role}]);
  } finally { await act(async()=>root.unmount()); }
});

it("просмотр встроенной версии не сохраняет её и не подменяет номер текущей",async()=>{
  const { Pipelines } = await import("../../src/ui/pipelines/list.tsx");
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  const host=document.createElement("div");
  const root=createRoot(host);
  const pipeline=vi.fn(async (_id:string,_v?:number,builtin?:boolean)=>builtin?
    {...def,version:1,stages:[{...def.stages[0],title:"Обновлённая стадия"}]}:def);
  const port={pipeline,pipelines:async()=>({pipelines:[{...def,builtinNewer:true}],builtin:null}),send:vi.fn()};
  try {
    await act(async()=>root.render(<Pipelines active port={port as never} roster={{roles:async()=>[],models:async()=>[]}}/>));
    expect(host.textContent).toContain("Есть новая встроенная версия");
    await act(async()=>Array.from(host.querySelectorAll("button")).find(b=>b.textContent==="Посмотреть")!.click());
    expect(pipeline).toHaveBeenLastCalledWith("d",undefined,true);
    expect(host.textContent).toContain("Обновлённая стадия");
    expect(host.textContent).toContain("Сохранить версию 4");
    expect(port.send).not.toHaveBeenCalled();
  } finally { await act(async()=>root.unmount()); }
});

it("показывает пропавшие модели автора и ревьюера с прежними именами", async () => {
  const { StageForm } = await import("../../src/ui/pipelines/stage-form.tsx");
  const host = document.createElement("div");
  const root = createRoot(host);
  const author = { ...role, needsModel: true, model: { providerId: "claude-code", modelId: "sonnet" } };
  const reviewer = { ...role, kind: "agent" as const, needsModel: true, model: { providerId: "claude-code", modelId: "opus" } };
  const set = vi.fn();
  try {
    await act(async () => root.render(<StageForm s={{ ...def.stages[0]!, roles: [author], verify: [reviewer] }}
      options={{ roles: [], models: [{ providerId: "codex", modelId: "c1" }] }} set={set} />));
    const forms = Array.from(host.querySelectorAll(".ip-assign"));
    expect(forms.map(form => form.querySelector("[role=status]")?.textContent)).toEqual(["Выберите модель", "Выберите модель"]);
    expect(forms.map(form => (form.querySelectorAll("select")[1] as HTMLSelectElement).selectedOptions[0]?.textContent))
      .toEqual(["claude-code · sonnet", "claude-code · opus"]);
    const choice = forms[0]!.querySelectorAll("select")[1]!;
    await act(async () => { choice.value = "0"; choice.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(set).toHaveBeenCalledWith({ roles: [{
      roleId: "go", roleTitle: "Автор", needsModel: false, model: { providerId: "codex", modelId: "c1" },
    }] });
  } finally {
    await act(async () => root.unmount());
  }
});

it("ошибка чтения каталога показывает причину и повтор в редакторе", async () => {
  const { Pipelines } = await import("../../src/ui/pipelines/list.tsx");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const models = vi.fn().mockRejectedValueOnce(new Error("catalog_unavailable")).mockResolvedValue([]);
  try {
    await act(async () => root.render(<Pipelines active port={{ pipelines: async () => ({ pipelines: [] }) } as never}
      roster={{ roles: async () => [], models }} />));
    expect(host.querySelector("[role=alert]")?.textContent).toContain("Не удалось прочитать каталог моделей");
    const repeat = [...Array.from(host.querySelectorAll("button"))].find((button) => button.textContent === "Повторить")!;
    await act(async () => repeat.click());
    expect(models).toHaveBeenCalledTimes(2);
    expect(host.querySelector("[role=alert]")).toBeNull();
  } finally { await act(async () => root.unmount()); }
});
