// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { watchChanges } from "../../src/ui/pipeline/live.ts";
import { motion } from "../../src/ui/pipeline/motion.ts";
import { ImperiumApp } from "../../src/ui/shell/imperium-app.tsx";
import { pipelinePort } from "../../src/ui/rpc/pipeline-port.ts";

it("moves only changed cards and marks updates without motion", () => {
  expect(motion("new", "work", false)).toBe("move");
  expect(motion("work", "work", false)).toBe("stay");
  expect(motion("work", "test", true)).toBe("mark");
  expect(motion(undefined, "work", false)).toBe("stay");
});

it("coalesces signals, retains the cursor after failure and recovers on reconnect", async () => {
  vi.useFakeTimers();
  let signal = () => {};
  const changes = vi.fn().mockResolvedValueOnce({ seq: 7 }).mockRejectedValueOnce(Error()).mockResolvedValue({ seq: 12 });
  const stop = watchChanges(
    {
      changes,
      subscribe(fn) {
        signal = fn;
        return () => {};
      },
    },
    async () => {},
    () => {},
    () => true,
  );
  signal();
  signal();
  signal();
  await vi.advanceTimersByTimeAsync(0);
  expect(changes.mock.calls).toEqual([[null], [7]]);
  await vi.advanceTimersByTimeAsync(14999);
  expect(changes).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  signal();
  await vi.advanceTimersByTimeAsync(0);
  expect(changes.mock.calls).toEqual([[null], [7], [7], [12]]);
  stop();
  vi.useRealTimers();
});

it("при откате курсора перечитывает полное состояние заявок", async () => {
  let signal = () => {};
  const changes = vi.fn().mockResolvedValueOnce({ seq: 42, runs: [], list: true, pipelines: true })
    .mockResolvedValueOnce({ seq: 3, runs: [], list: false, pipelines: false })
    .mockResolvedValue({ seq: 3, runs: ["restored"], list: true, pipelines: true });
  const apply = vi.fn(async () => {});
  const stop = watchChanges({ changes, subscribe(fn) { signal = fn; return () => {}; } }, apply, () => {}, () => true);
  try {
    await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    signal();
    await vi.waitFor(() => expect(changes.mock.calls).toEqual([[null], [42], [null]]));
    expect(apply).toHaveBeenLastCalledWith({ seq: 3, runs: ["restored"], list: true, pipelines: true }, true);
  } finally { stop(); }
});

it("opens a run from the real shell, updates from RPC and sends one command per decision", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let state = "backlog";
  const run = () => ({
    runId: "r",
    projectId: "p",
    title: "Todo",
    state,
    version: 3,
    stageTitle: "Разработка",
    now: { kind: "working" },
    rev: 4,
    accepted: 1,
    total: 24,
  });
  const submit = vi.fn(async ({ name }) => {
    state = name.endsWith("start") ? "running" : name.endsWith("pause") ? "paused" : "stopped";
    return { kind: "answer", result: { status: "ok" } } as const;
  });
  function view(method: string) {
    if (method === "view.changes") return { seq: 2, runs: ["r"], list: true, pipelines: true };
    if (method === "view.cards") return {
      ideas: state === "backlog" ? [{...run(),text:"Todo"}] : [],
      cards: state === "backlog" ? [] : [{cardId:"c0",title:"Работа 0",runTitle:"Todo",runId:"r",state:"new"}],
      questions: [],
    };
    if (method === "view.runs") return { runs: [run()] };
    if (method === "view.pipelines") return { pipelines: [] };
    if (method === "view.run")
      return {
        run: run(),
        stages: [{ key: "a", title: "Разработка", state: "current" }],
        cards: Array.from({ length: 24 }, (_, i) => ({
          cardId: "c" + i,
          no: i + 1,
          stageKey: "a",
          title: "Работа " + i,
          state: i ? "new" : "waiting_owner",
          waiting: i ? null : { reason: "returns_exceeded", actions: ["stop"] },
          steps: i ? [] : [{kind:"commands", state:"failed", round:1, commands:[
            {command:"lint",exitCode:null,timedOut:false,durationMs:0,tail:"missing"},
            {command:"test",exitCode:null,timedOut:true,durationMs:500,tail:""}
          ]}],
          after: i === 1 ? ["c0"] : [],
          blocks: [],
          returns: { used: 0, limit: 2 },
        })),
      };
    throw Error(method);
  }
  const port = pipelinePort(
    {
      async call(method, input) {
        if ((input as { findingsFor?: string } | undefined)?.findingsFor) return { ok: true, value: [] };
        return { ok: true, value: view(method) };
      },
    },
    { submit } as never,
  );
  const click = async (label: string) =>
    act(async () => {
      const button = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes(label));
      expect(button, label).toBeDefined();
      button!.click();
      button!.click();
    });
  try {
    await act(async () => root.render(<ImperiumApp pipeline={port} projectsInHost rightMode="host" />));
    expect(host.querySelectorAll("[draggable=true]")).toHaveLength(1);
    await click("В работу");
    await click("В работу");
    await click("Список заявок");
    await click("Todo");
    expect(host.querySelectorAll("[data-pipe-card]")).toHaveLength(24);
    expect(host.textContent).toContain("Исчерпан лимит возвратов");
    expect(host.querySelectorAll("[draggable=true]")).toHaveLength(0);
    await click("Работа 0");
    expect(host.querySelector("dialog")?.textContent).toContain("lint · Команда не запустилась");
    expect(host.querySelector("dialog")?.textContent).toContain("test · Время вышло");
    await act(async () => host.querySelector<HTMLButtonElement>("dialog [data-part=cancel]")!.click());
    await click("Гант");
    expect(host.querySelectorAll(".ig-row")).toHaveLength(24);
    expect(host.textContent).toContain("Блокирует №2");
    await act(async () =>
      Array.from(host.querySelectorAll("button"))
        .find((b) => b.textContent === "Только связанные")!
        .click(),
    );
    expect(host.querySelectorAll(".ig-row")).toHaveLength(2);
    expect(host.querySelectorAll(".ig-bar[data-future=true]")).toHaveLength(1);
    expect(host.querySelector(".ig-bar[data-state=waiting_owner]")?.getAttribute("data-future")).toBe("false");
    await click("Доска");
    expect(host.querySelectorAll("[data-pipe-card]")).toHaveLength(24);
    await click("Пауза");
    await click("Остановить");
    expect(submit).toHaveBeenCalledTimes(2);
    const stop = host.querySelector<HTMLButtonElement>("dialog [data-part=actions] button:last-child")!;
    expect(stop.textContent).toBe("Остановить");
    await act(async () => stop.click());
    expect(submit.mock.calls.map(([c]) => c.name)).toEqual(["pipeline.run.start", "pipeline.run.pause", "pipeline.run.stop"]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("rejects a different run before starting a backlog item", async () => {
  const port = pipelinePort(
    {
      async call() {
        return { ok: true, value: { run: { runId: "other", rev: 5 }, stages: [], cards: [] } };
      },
    },
    { submit: vi.fn() },
  );
  await expect(port.run("wanted")).rejects.toThrow("invalid_run");
});

it("expands just the changed card for five seconds and ignores identical reads", async () => {
  const { MovingColumns } = await import("../../src/ui/pipeline/motion.ts");
  vi.useFakeTimers();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const draw = async (state: string) =>
    act(async () =>
      root.render(
        <MovingColumns>
          <div>{state === "new" && <article data-pipe-card="1" data-status={state} />}</div>
          <div>
            {state !== "new" && <article data-pipe-card="1" data-status={state} />}
            <article data-pipe-card="2" data-status="work" />
          </div>
        </MovingColumns>,
      ),
    );
  const fresh = () => Array.from(host.querySelectorAll<HTMLElement>("[data-fresh]")).map((n) => n.dataset.pipeCard);
  try {
    await draw("new");
    expect(fresh()).toEqual([]);
    await draw("work");
    expect(fresh()).toEqual(["1"]);
    await vi.advanceTimersByTimeAsync(3000);
    await draw("work");
    await vi.advanceTimersByTimeAsync(1999);
    expect(fresh()).toEqual(["1"]);
    await vi.advanceTimersByTimeAsync(1);
    expect(fresh()).toEqual([]);
    await draw("review");
    expect(fresh()).toEqual(["1"]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  }
});
it("keeps the active card when the server moves it", async () => {
  const { MovingColumns } = await import("../../src/ui/pipeline/motion.ts");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const draw = async (moved: boolean) =>
    act(async () =>
      root.render(
        <MovingColumns>
          {[false, true].map((side) => (
            <div key={String(side)}>
              {side === moved && (
                <article data-pipe-card="1" data-status={String(side)}>
                  <button>Открыть</button>
                </article>
              )}
            </div>
          ))}
        </MovingColumns>,
      ),
    );
  try {
    await draw(false);
    host.querySelector("button")!.focus();
    await draw(true);
    expect(document.activeElement).toBe(host.querySelector("button"));
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
it.each(["no_reply", "transaction_aborted"])("treats unknown %s as a lost answer and reuses the id, reports merge metadata", async (code) => {
  const { errors } = await import("../../src/ui/i18n/ru/pipeline.ts");
  const submit = vi
    .fn()
    .mockResolvedValueOnce({ kind: "answer", result: { status: "unknown", error: { code } } })
    .mockResolvedValueOnce({ kind: "answer", result: { status: "ok", result: { hooks_skipped: true, author: "Иван" } } });
  const port = pipelinePort({ call: vi.fn() }, { submit });
  const draft = { name: "pipeline.run.accept", scope: { campaign: "r" }, expectedRev: 3, payload: { merge: true } };
  const first = await port.send(draft);
  expect(first.ok).toBe(false);
  expect(first).toMatchObject({ok:false, code:"no_reply"});
  expect(errors.no_reply).toContain("Ответ не получен");
  expect(await port.send(draft)).toMatchObject({ ok: true, mergeAuthor: "Иван" });
  expect(submit.mock.calls[0][0].commandId).toBe(submit.mock.calls[1][0].commandId);
});
it("waits for the snapshot after success, and rechecks no_reply", async () => {
  const { useRuns } = await import("../../src/ui/pipeline/use-runs.ts");
  const { createElement } = await import("react");
  const host = document.createElement("div");
  const root = createRoot(host);
  let ui!: ReturnType<typeof useRuns>;
  let resolve!: (value: never[]) => void;
  const promise = new Promise<never[]>((done) => {
    resolve = done;
  });
  const port = {
    changes: async () => ({ seq: 1, list: false, pipelines: false, runs: [] }),
    subscribe: () => () => {},
    pipelines: async () => ({pipelines:[],builtin:null}),
    runs: vi.fn().mockResolvedValueOnce([]).mockReturnValueOnce(promise).mockResolvedValue([]),
    send: vi.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false, code: "no_reply" }),
  };
  function App() {
    ui = useRuns(port as never, null);
    return createElement("div", { ref: ui.anchor });
  }
  const draft = { name: "pipeline.run.stop", scope: { campaign: "c" }, payload: {} };
  try {
    await act(async () => root.render(<App />));
    await act(async () => {
      await ui.send(draft);
    });
    expect(ui.busy).toBe(true);
    await act(async () => {
      resolve([]);
    });
    expect(ui.busy).toBe(false);
    await act(async () => {
      await ui.send(draft);
    });
    expect(port.runs).toHaveBeenCalledTimes(3);
    expect(ui.error?.code).toBe("checked");
  } finally {
    await act(async () => root.unmount());
  }
});

it.each(["start", "resume"])("shows the missing profile and keeps the action on %s refusal", async (verb) => {
  const params = { role: "Тестировщик", model: "Haiku" };
  const waiting = verb === "resume";
  const run = {
    runId: "r", rev: 5, title: "Todo", text: "Сделать Todo", state: waiting ? "waiting_owner" : "backlog",
    now: { kind: waiting ? "waiting_owner" : "planned" },
    waiting: waiting ? { reason: "profile_missing", params, cardId: null, actions: ["resume"] } : null,
  };
  const send = vi.fn().mockResolvedValue({ ok: false, code: "profile_unavailable", params });
  const port = {
    changes: async () => ({ seq: 1, runs: [] }),
    subscribe: () => () => {},
    runs: async () => [run],
    pipelines: async () => ({pipelines:[],builtin:null}),
    run: async () => ({ run, stages: [], cards: [] }),
    send,
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const action = () => Array.from(host.querySelectorAll("button"))
    .find((button) => button.textContent === (waiting ? "Продолжить" : "В работу"))!;
  try {
    await act(async () => root.render(<ImperiumApp pipeline={port as never} projectsInHost rightMode="host" />));
    if (waiting) {
      await act(async () => host.querySelector<HTMLButtonElement>("button.ip-row")!.click());
      expect(host.querySelector(".ip-wait")?.textContent).toContain("Нет агента для роли «Тестировщик» на модели «Haiku»");
    }
    if (!waiting) await act(async () => action().click());
    await act(async () => action().click());
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ name: "pipeline.run." + verb }));
    expect(host.querySelector(".ip [role=alert]")?.textContent).toContain("Нет агента для роли «Тестировщик» на модели «Haiku»");
    expect(action().disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("refreshes an unchanged open run after wake and on window return", async () => {
  const { useRuns } = await import("../../src/ui/pipeline/use-runs.ts");
  const host = document.createElement("div");
  const root = createRoot(host);
  let ui!: ReturnType<typeof useRuns>;
  let signal = () => {};
  const run = vi.fn().mockResolvedValue({now:100, run:{runId:"r", waiting:null}});
  const port = {
    changes: async () => ({seq:1, runs:[], list:false, pipelines:false}),
    subscribe(fn:()=>void) { signal=fn; return () => {}; },
    pipelines: async () => ({pipelines:[],builtin:null}), runs: async () => [], run,
  };
  function App() {
    ui = useRuns(port as never, null);
    return <div ref={ui.anchor} />;
  }
  const clock = vi.spyOn(Date,"now").mockReturnValue(100000);
  try {
    await act(async () => root.render(<App />));
    await act(async () => ui.open("r"));
    await act(async () => signal());
    expect(run).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(28900000);
    await act(async () => signal());
    expect(run).toHaveBeenCalledTimes(2);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(run).toHaveBeenCalledTimes(3);
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(run).toHaveBeenCalledTimes(4);
  } finally {
    clock.mockRestore();
    await act(async () => root.unmount());
  }
});

it("обычный проект выбирает «Разработку» по id и не предлагает «Новый проект»", async () => {
  const {Create} = await import("../../src/ui/pipeline/create.tsx");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const text = "Я".repeat(201);
  const submit = vi.fn().mockResolvedValue({kind:"answer",result:{status:"ok",entity_refs:[{type:"campaign",id:"r"}]}});
  const port = pipelinePort({} as never,{submit} as never);
  let answer;
  try {
    await act(async () => root.render(<Create loading={false} offline={false} pipes={[
      {pipelineId:"custom",name:"Альтернатива",version:1} as never,
      {pipelineId:"new-project",name:"Новый проект",version:1} as never,
      {pipelineId:"development",name:"Разработка",version:1} as never,
    ]}
      project="p" projects={{list:async()=>({projects:[{projectId:"p",name:"Todo",bindings:[{state:"active"}]}]})} as never}
      busy={false} close={()=>{}} send={async draft=>{answer=await port.send(draft);}} />));
    const pipeline = Array.from(host.querySelectorAll("select")).find((select) => Array.from(select.options).some((option) => option.value === "development"))!;
    expect(Array.from(pipeline.options).map((option) => option.value))
      .toEqual(["custom", "development"]);
    expect(pipeline.value).toBe("development");
    const input=host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(input,text);
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await act(async () => host.querySelector<HTMLButtonElement>("[data-part=actions] button:last-child")!.click());
    expect(answer).toMatchObject({ok:true,id:"r"});
    expect(submit.mock.calls[0][0]).toMatchObject({name:"pipeline.run.create",scope:{project:"p"},
      payload:{pipeline_id:"development",title:"Я".repeat(200),text,start:true}});
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it("после исчезновения выбранного конвейера форму нельзя отправить со сменившимся id", async () => {
  const { Create } = await import("../../src/ui/pipeline/create.tsx");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const send = vi.fn();
  const projects = { list: async () => ({ projects: [{ projectId: "p", name: "Todo", bindings: [{ state: "active" }] }] }) } as never;
  const render = (custom: boolean) => act(async () => root.render(<Create loading={false} offline={false}
    pipes={[{ pipelineId: "development", name: "Разработка", version: 1 }, ...(custom ? [{ pipelineId: "custom", name: "Своя", version: 1 }] : [])] as never}
    project="p" projects={projects} busy={false} close={() => {}} send={send} />));
  try {
    await render(true);
    const field = Array.from(host.querySelectorAll("select")).find((item) => Array.from(item.options).some(({ value }) => value === "custom"))!;
    await act(async () => {
      field.value = "custom";
      field.dispatchEvent(new Event("change", { bubbles: true }));
      const input = host.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "Есть идея");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await render(false);
    expect(field.value).toBe("");
    const start = host.querySelector<HTMLButtonElement>("[data-part=actions] button:last-child")!;
    expect(start.disabled).toBe(true);
    await act(async () => start.click());
    expect(send).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it("после смены итога перечитывает показанную вершину и не отправляет повтор сам", async () => {
  const { Workspace } = await import("../../src/ui/pipeline/workspace.tsx");
  const host = document.createElement("div");
  const root = createRoot(host);
  const run = { runId: "r", rev: 3, state: "waiting_owner", title: "Итог", now: { kind: "working" },
    waiting: { reason: "result_ready", cardId: null, actions: ["accept_merge","accept_keep"],
      params: { checkedCommands: 2, checkedHead: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" } } };
  const submit = vi.fn().mockResolvedValueOnce({kind:"answer",result:{status:"rejected",error:{code:"result_shown_changed"}}})
    .mockResolvedValue({kind:"answer",result:{status:"unknown",error:{code:"outcome_unknown"}}});
  let head: string | null = "first";
  const port = pipelinePort({call: vi.fn(async (m) => ({ok:true,value:
    m === "view.runs" ? {runs:[run]} : m === "view.pipelines" ? {pipelines:[]} : m === "view.changes" ?
      {seq:1,runs:[]} : {run:{...run,resultHead:head},stages:[],cards:[]}
  }))} as never, {submit});
  const click = async (label:string) => act(async () => {
    const b = Array.from(host.querySelectorAll("button")).find(b => b.textContent?.includes(label));
    expect(b,label).toBeDefined();
    b!.click();
  });
  try {
    await act(async () => root.render(<Workspace project={null} port={port}/>));
    await click("Итог");
    expect(host.textContent).toContain("Проверено целиком: 2 команд, коммит aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    head = "second";
    await click("Принять и влить");
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0][0].payload).toEqual({merge:true,shown_head:"first"});
    expect(host.textContent).toContain("Итог изменился");
    await click("Принять и влить");
    expect(submit.mock.calls[1][0].payload).toEqual({merge:true,shown_head:"second"});
    expect(host.textContent).toContain("Исход слияния неизвестен");
    head = null;
    await click("Принять и влить");
    expect(submit.mock.calls[2][0].commandId).toBe(submit.mock.calls[1][0].commandId);
    await click("Принять и влить");
    expect(submit.mock.calls[3][0].payload).toEqual({merge:true});
    await click("Принять, ветку оставить");
    expect(submit.mock.calls[4][0].payload).toEqual({merge:false});
  } finally { await act(async () => root.unmount()); }
});

it("сигнал восстановления перечитывает окно и при совпадающем номере изменений", async () => {
  const view = vi.fn(async () => ({ value: { seq: 11, runs: [], list: true, pipelines: true }, ok: true }));
  const port = pipelinePort({ call: view }, {} as Parameters<typeof pipelinePort>[1]);
  const apply = vi.fn(async () => {});
  const stop = watchChanges(port, apply, () => {}, () => true);
  try {
    await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    port.restored();
    await vi.waitFor(() => expect(view.mock.calls).toEqual([["view.changes", { since: null }], ["view.changes", { since: null }]]));
    await vi.waitFor(() => expect(apply).toHaveBeenLastCalledWith({ seq: 11, runs: [], list: true, pipelines: true }, true));
  } finally { stop(); }
});
