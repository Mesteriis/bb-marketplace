// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Workspace } from "../../src/ui/pipeline/workspace.tsx";
import { locationFor } from "../../src/ui/pipeline/place.ts";
import type { PipelinePort } from "../../src/ui/pipeline/port.ts";

function panel() {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const row = { runId: "r", state: "running", title: "Заявка", now: { kind: "working" } };
  let signal = () => {};
  const reads = {
    subscribe(fn: () => void) { signal = fn; return () => {}; },
    changes: vi.fn().mockResolvedValue({ seq: 1, runs: [], pipelines: false, list: false }),
    runs: vi.fn().mockResolvedValue([row]),
    pipelines: vi.fn().mockResolvedValue({ pipelines: [], builtin: null }),
    run: vi.fn().mockResolvedValue({ run: row, cards: [], stages: [] }),
  };
  const port = reads as unknown as PipelinePort;
  return {
    host, reads, port,
    signal: () => act(async () => signal()),
    mount: () => act(async () => root.render(<Workspace project={null} port={port}/>)),
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
      vi.useRealTimers();
    },
  };
}

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it("перечитывает снятый вопрос сразу и сохраняет отправленный черновик", async () => {
  const ui = panel();
  locationFor(ui.port, null).id = "r";
  const data = (id: string, label: string) => ({
    run: { runId: "r", state: "running", title: "Архив", now: { kind: "working" } }, cards: [], stages: [],
    productQuestion: { id, rev: 1, head: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", groups: [
      { reasonKind: "access", affectedR: ["R1"], alternatives: [{ id: "team", label, consequence: "Доступ к архиву", patch: [] }],
        recommendation: "team", why: "Удобно открыть" },
    ] },
  });
  ui.reads.run.mockResolvedValue(data("old", "Видит вся команда"));
  const send = vi.fn(async () => ({ ok: false as const, code: "result_shown_changed", params: { productChoice: 1 } }));
  ui.port.send = send;
  try {
    await ui.mount();
    const field = ui.host.querySelector<HTMLInputElement>("#product-question input")!;
    await act(async () => field.click());
    ui.reads.run.mockResolvedValue(data("new", "Доступ только группе"));
    await act(async () => ui.host.querySelector<HTMLButtonElement>("#product-question button")!.click());
    expect(ui.reads.run).toHaveBeenCalledTimes(2);
    expect(ui.host.textContent).toContain("Вопрос устарел");
    expect(ui.host.textContent).toContain("Видит вся команда");
    expect(ui.host.textContent).toContain("Доступ только группе");
    expect(ui.host.querySelector<HTMLInputElement>("#product-question input")?.checked).toBe(false);
    expect(send.mock.calls).toHaveLength(1);
  } finally { await ui.close(); }
});

it("начинает чтение в скрытой панели и принимает сигналы после перемещения в другую колонку", async () => {
  const ui = panel();
  try {
    ui.host.setAttribute("inert", "");
    await ui.mount();
    expect(ui.host.querySelector(".ip-table")).not.toBeNull();
    ui.host.removeAttribute("inert");
    const parent = document.createElement("div");
    parent.setAttribute("aria-hidden", "true");
    parent.append(ui.host);
    await advance(0);
    const count = ui.reads.changes.mock.calls.length;
    await ui.signal();
    expect(ui.reads.changes).toHaveBeenCalledTimes(count + 1);
    await advance(60000);
    expect(ui.reads.changes.mock.calls.length).toBeGreaterThan(count + 1);
  } finally { await ui.close(); }
});

it.each(["changes","runs","pipelines","run"] as const)("срок чтения %s, восстановление и поздний ответ", async method => {
  const ui = panel();
  let resolve!: (value: unknown) => void;
  ui.reads[method].mockReturnValueOnce(new Promise(done => { resolve = done; }));
  if (method === "run") locationFor(ui.port, null).id = "r";
  try {
    if (method === "changes") ui.host.setAttribute("aria-hidden","true");
    await ui.mount();
    expect(ui.reads[method]).toHaveBeenCalledOnce();
    if (method === "pipelines") expect(ui.host.querySelector(".ip-table")).not.toBeNull();
    await advance(9999);
    expect(ui.host.textContent).not.toContain("Сервер не отвечает");
    await advance(1);
    expect(ui.host.textContent).toContain("Сервер не отвечает");
    expect(ui.host.textContent).toContain("Повторить");
    await advance(5000);
    expect(ui.reads[method]).toHaveBeenCalledTimes(2);
    expect(ui.host.textContent).not.toContain("Сервер не отвечает");
    await act(async () => resolve(null));
    expect(ui.host.textContent).toContain("Заявка");
    expect(ui.host.textContent).not.toContain("Сервер не отвечает");
  } finally { await ui.close(); }
});

it("заявка и её обновления не ждут каталога", async () => {
  const ui = panel();
  locationFor(ui.port, null).id = "r";
  ui.reads.pipelines.mockReturnValue(new Promise(() => {}));
  try {
    await ui.mount();
    expect(ui.host.querySelector(".ip-columns")).not.toBeNull();
    ui.reads.changes.mockResolvedValue({seq:2, runs:["r"]});
    await ui.signal();
    expect(ui.reads.run).toHaveBeenCalledTimes(2);
  } finally { await ui.close(); }
});

it("материалы перечитываются через 2,5 секунды только при открытом выборе", async () => {
  const ui = panel();
  locationFor(ui.port, null).id = "r";
  const waiting = { reason: "result_ready", cardId: null, since: 1, params: {}, actions: ["choose", "return", "stop"] };
  const run = { runId: "r", state: "waiting_owner", title: "Заявка", now: { kind: "waiting" }, waiting, resultHead: "a".repeat(40) };
  ui.reads.run
    .mockResolvedValueOnce({ run: { ...run, projectChoice: null }, cards: [], stages: [] })
    .mockResolvedValueOnce({ run: { ...run, projectChoice: null }, cards: [], stages: [] })
    .mockResolvedValue({ run: { ...run, projectChoice: { brief: "Кандидат: B", objections: [] } }, cards: [], stages: [] });
  const click = (label: string) => act(async () => {
    Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.trim() === label)!.click();
  });
  try {
    await ui.mount();
    expect(ui.reads.run).toHaveBeenCalledTimes(1);
    expect(ui.host.textContent).toContain("Рекомендация Штаба недоступна");
    await advance(15000);
    expect(ui.reads.run).toHaveBeenCalledTimes(1);
    await click("Выбрать способ");
    await advance(2499);
    expect(ui.reads.run).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(ui.reads.run).toHaveBeenCalledTimes(2);
    await click("Отмена");
    await advance(30000);
    expect(ui.reads.run).toHaveBeenCalledTimes(2);
    await click("Выбрать способ");
    await advance(2500);
    expect(ui.reads.run).toHaveBeenCalledTimes(3);
    expect(ui.host.textContent).toContain("Рекомендация Штаба: B");
    await advance(60000);
    expect(ui.reads.run).toHaveBeenCalledTimes(3);
  } finally { await ui.close(); }
});

it.each([3500, 14_500])("медленный ответ за %s мс не запускает параллельный или запланированный повтор", async (delay) => {
  const ui = panel();
  locationFor(ui.port, null).id = "r";
  const waiting = { reason: "result_ready", cardId: null, since: 1, params: {}, actions: ["choose"] };
  const run = { runId: "r", state: "waiting_owner", title: "Заявка", now: { kind: "waiting" }, waiting, resultHead: "a".repeat(40) };
  let answer!: (value: unknown) => void;
  const reading = new Promise((resolve) => { answer = resolve; });
  ui.reads.run.mockResolvedValueOnce({ run: { ...run, projectChoice: null }, cards: [], stages: [] }).mockReturnValue(reading);
  try {
    await ui.mount();
    await act(async () => Array.from(ui.host.querySelectorAll("button")).find((button) => button.textContent === "Выбрать способ")!.click());
    await advance(2500);
    expect(ui.reads.run).toHaveBeenCalledTimes(2);
    await advance(delay);
    expect(ui.reads.run).toHaveBeenCalledTimes(2);
    await act(async () => answer({ run: { ...run, projectChoice: { brief: "Кандидат: B", objections: [] } }, cards: [], stages: [] }));
    await advance(30_000);
    expect(ui.reads.run).toHaveBeenCalledTimes(2);
    expect(ui.host.textContent).toContain("Рекомендация Штаба: B");
  } finally { await ui.close(); }
});

it("открытие выбора учитывает чтение, уже начатое по сигналу", async () => {
  const ui = panel();
  locationFor(ui.port, null).id = "r";
  const waiting = { reason: "result_ready", cardId: null, since: 1, params: {}, actions: ["choose"] };
  const run = { runId: "r", state: "waiting_owner", title: "Заявка", now: { kind: "waiting" }, waiting, resultHead: "a".repeat(40) };
  let answer!: (value: unknown) => void;
  const reading = new Promise((resolve) => { answer = resolve; });
  ui.reads.run.mockResolvedValueOnce({ run: { ...run, projectChoice: null }, cards: [], stages: [] }).mockReturnValue(reading);
  try {
    await ui.mount();
    ui.reads.changes.mockResolvedValue({ seq: 2, runs: ["r"] });
    await ui.signal();
    expect(ui.reads.run).toHaveBeenCalledTimes(2);
    ui.reads.changes.mockResolvedValue({ seq: 2, runs: [] });
    await act(async () => Array.from(ui.host.querySelectorAll("button")).find((button) => button.textContent === "Выбрать способ")!.click());
    await advance(12_500);
    expect(ui.reads.run).toHaveBeenCalledTimes(2);
    await act(async () => answer({ run: { ...run, projectChoice: { brief: "Кандидат: B", objections: [] } }, cards: [], stages: [] }));
    await advance(30_000);
    expect(ui.reads.run).toHaveBeenCalledTimes(2);
    expect(ui.host.textContent).toContain("Рекомендация Штаба: B");
  } finally { await ui.close(); }
});

it("возврат на доску не показывает старое Слияние даже на первом кадре до ответа view.cards", async () => {
  const ui = panel();
  const run = { runId:"r", state:"running", title:"Заявка", now:{kind:"working"} };
  const card = { runId:"r", runTitle:"Заявка", cardId:"form", title:"Форма добавления", no:7, round:1,
    kind:"work", state:"merging", rev:10, after:[], blocks:[], steps:[], returns:{used:0,limit:2} };
  const done = {...card,state:"accepted",rev:11};
  const board = { cards:[card], ideas:[], questions:[], paused:[], doneTotal:0 };
  let release!:(value:unknown)=>void;
  const cards=vi.fn().mockResolvedValueOnce(board).mockReturnValueOnce(new Promise(r=>release=r));
  Object.assign(ui.port,{cards});
  ui.reads.run.mockResolvedValue({run,cards:[done],stages:[],now:1});
  const press = async (label:string) => act(async()=>{
    Array.from(ui.host.querySelectorAll("button")).find(b=>b.textContent?.trim()===label)!.click();
  });
  const status=()=>ui.host.querySelector('[data-pipe-card="form"]')?.getAttribute("data-status");
  try {
    await ui.mount();
    expect(status()).toContain("merging");
    await press("Список заявок");
    await act(async()=>ui.host.querySelector<HTMLButtonElement>("button.ip-row")!.click());
    expect(status()).toContain("accepted");
    await press("‹ Все заявки");
    await press("Доска проекта");
    expect(cards).toHaveBeenCalledTimes(2);
    expect(status() ?? "").not.toContain("merging");
    await act(async()=>release({...board,cards:[done],doneTotal:1}));
    expect(status()).toContain("accepted");
  } finally { await ui.close(); }
});
