// @vitest-environment jsdom
// T1519, п. 2: кнопка над доской и выбор проекта формы кампании (форма — P5-09).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { NewCampaign } from "../../src/ui/campaigns/new-campaign.tsx";
import { NotSent } from "../../src/ui/not-sent.ts";
import type { CommandSender, Sent } from "../../src/ui/owner/command-sender.ts";
import { campaignPort } from "../../src/ui/rpc/campaign-port.ts";
import type { CampaignFormPort } from "../../src/ui/campaigns/campaign-form.tsx";
import type { ProjectsPort, ProjectsSnapshot } from "../../src/ui/ports.ts";
import { createUiStore } from "../../src/ui/state/view-state.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const binding = (bindingId: string, nodeId: string, state: "active" | "unbound" = "active") =>
  ({ bindingId, rev: 1, nodeId, bbProjectId: bindingId, state, refState: "ok" as const, repository: null });
const SNAPSHOT: ProjectsSnapshot = {
  nodes: [
    { nodeId: "here", name: null, local: true, admission: "admitted", linkState: "up", confirmedAt: null },
    { nodeId: "far", name: "far", local: false, admission: "admitted", linkState: "up", confirmedAt: null },
  ],
  projects: [
    { projectId: "p1", name: "Первый", rev: 1, bindings: [binding("b1", "here")] },
    { projectId: "p2", name: "Второй", rev: 1, bindings: [binding("b2", "here")] },
    { projectId: "p3", name: "Чужой узел", rev: 1, bindings: [binding("b3", "far")] },
    { projectId: "p4", name: "Отвязан", rev: 1, bindings: [binding("b4", "here", "unbound")] },
  ],
};
const roots: { root: Root; host: HTMLElement }[] = [];
afterEach(() => {
  for (const { root, host } of roots.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
});
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

async function mount(snapshot: ProjectsSnapshot = SNAPSHOT, selected: string | null = null, given?: CampaignFormPort) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  const store = createUiStore();
  if (selected !== null) store.selectProject(selected);
  const created: string[] = [];
  const port: CampaignFormPort = given ?? { create: async (input) => (created.push(input.projectId), { ok: true, campaignId: "c" }) };
  let listed = snapshot;
  const projects = { list: async () => listed } as ProjectsPort;
  /** Перечень проектов перечитан: другой и с новой ревизией. */
  const relist = async (next: ProjectsSnapshot) => {
    listed = next;
    act(() => store.setRevision((store.get().revision ?? 0) + 1, false));
    await settle();
  };
  act(() => root.render(<NewCampaign store={store} projects={projects} port={port} />));
  await settle();
  const button = (label: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label);
  const click = (label: string) => act(async () => { button(label)!.focus(); button(label)!.click(); });
  const select = () => host.querySelector<HTMLSelectElement>('[name="campaign_project"]');
  return { host, button, click, select, created, relist };
}

const set = (element: HTMLSelectElement | HTMLInputElement, value: string) => act(() => {
  const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
});

describe("новая кампания над доской", () => {
  it("предлагаются проекты с действующей привязкой на своём узле; выбранный в списке — предвыбран", async () => {
    const view = await mount(SNAPSHOT, "p2");
    await view.click("Создать кампанию");
    expect(Array.from(view.select()!.options, (o) => o.textContent)).toEqual(["Первый", "Второй"]);
    expect([view.select()!.value, document.activeElement === view.select()]).toEqual(["p2", true]);
  });

  it("выбранный проект без привязки здесь — предвыбран первый из предлагаемых", async () => {
    const view = await mount(SNAPSHOT, "p3");
    await view.click("Создать кампанию");
    expect(view.select()!.value).toBe("p1");
  });

  it("набранное остаётся при смене проекта; Escape закрывает и возвращает фокус на кнопку", async () => {
    const view = await mount();
    await view.click("Создать кампанию");
    const title = view.host.querySelector<HTMLInputElement>('[name="title"]')!;
    set(title, "Пульт");
    set(view.select()!, "p2");
    expect(view.host.querySelector<HTMLInputElement>('[name="title"]')!.value).toBe("Пульт");
    const escape = () => act(() => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    title.focus();
    // D1210: из поля первый Escape только снимает фокус, форма и набранное на месте.
    escape();
    expect([view.select() === null, title.value, document.activeElement]).toEqual([false, "Пульт", document.body]);
    view.button("Закрыть")!.focus();
    escape();
    expect([view.select(), document.activeElement === view.button("Создать кампанию")]).toEqual([null, true]);
  });

  it("создаётся в выбранном проекте; «Закрыть» убирает форму", async () => {
    const view = await mount();
    await view.click("Создать кампанию");
    set(view.select()!, "p2");
    // Пока форма открыта, кнопка с этим названием одна — отправка формы.
    expect(Array.from(view.host.querySelectorAll("button"), (b) => b.textContent).filter((name) => name === "Создать кампанию")).toHaveLength(1);
    await view.click("Создать кампанию");
    await settle();
    expect(view.created).toEqual(["p2"]);
    await view.click("Закрыть");
    expect(view.select()).toBeNull();
  });

  it("некуда создавать — кнопки нет", async () => {
    const view = await mount({ ...SNAPSHOT, projects: SNAPSHOT.projects.slice(2) });
    expect(view.button("Создать кампанию")).toBeUndefined();
  });
});

type View = Awaited<ReturnType<typeof mount>>;

/** Отправка, которую тест сам завершает: ответом, потерей или отменой фразы. */
function deferredPort() {
  const sent: { resolve: (answer: unknown) => void; reject: (error: unknown) => void }[] = [];
  const port: CampaignFormPort = { create: () => new Promise((resolve, reject) => void sent.push({ resolve: resolve as never, reject })) };
  return { port, sent };
}

async function send(view: View, title: string) {
  await view.click("Создать кампанию");
  set(view.host.querySelector<HTMLInputElement>('[name="title"]')!, title);
  await act(async () => view.host.querySelector("form")!.requestSubmit());
}

const said = (view: View) => Array.from(view.host.querySelectorAll('[role="status"], [role="alert"]'), (e) => e.textContent);
const submit = (view: View) => view.host.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
const NOT_CONFIRMED = "Создание не подтверждено. Повторная отправка тех же значений не создаст вторую кампанию";

describe("форму закрыли раньше ответа (D1051)", () => {
  it.each([["«Закрыть»", "close"], ["Escape", "escape"]] as const)("%s после потерянного ответа: те же значения уходят с тем же command_id", async (_name, how) => {
    const ids: string[] = [];
    const lost: Sent = { kind: "answer", result: { status: "unknown", entity_refs: [], event_id: null } };
    const commands: CommandSender = { submit: async (command) => (ids.push(command.commandId), lost) };
    const view = await mount(SNAPSHOT, null, campaignPort(commands, () => {}));
    await send(view, "Пульт");
    await settle();
    if (how === "close") await view.click("Закрыть");
    else await act(async () => void view.select()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(view.host.querySelector("form")).toBeNull();
    await send(view, "Пульт");
    await view.click("Закрыть");
    await send(view, "Пульт-2");
    await settle();
    expect(ids).toHaveLength(3);
    expect([ids[1] === ids[0], ids[2] === ids[0]]).toEqual([true, false]);
  });

  const lostAnswer = (sent: ReturnType<typeof deferredPort>["sent"]) => sent[0]!.reject(new Error("unconfirmed"));

  it.each([
    ["потерянный ответ", lostAnswer, NOT_CONFIRMED],
    ["создана", (sent: ReturnType<typeof deferredPort>["sent"]) => sent[0]!.resolve({ ok: true, campaignId: "c9" }), "Кампания создана"],
    ["отказ", (sent: ReturnType<typeof deferredPort>["sent"]) =>
      sent[0]!.resolve({ ok: false, code: "campaign_completed", status: "rejected", retryable: false }), "Кампания завершена: новых задач и назначений нет"],
  ])("%s: исход назван при следующем открытии, один раз, и новую форму не запирает", async (_name, finish, outcome) => {
    const { port, sent } = deferredPort();
    const view = await mount(SNAPSHOT, null, port);
    await send(view, "Пульт");
    await view.click("Закрыть");
    await act(async () => finish(sent));
    await view.click("Создать кампанию");
    expect(said(view)).toEqual([`Прежняя отправка «Пульт»: ${outcome}`]);
    expect([submit(view).disabled, view.host.querySelector<HTMLInputElement>('[name="title"]')!.readOnly]).toEqual([false, false]);
    await view.click("Закрыть");
    await view.click("Создать кампанию");
    expect(said(view)).toEqual([]);
  });

  it("открыли снова раньше ответа — исход появляется, когда пришёл; следующая отправка его не повторяет", async () => {
    const { port, sent } = deferredPort();
    const view = await mount(SNAPSHOT, null, port);
    await send(view, "Пульт");
    await view.click("Закрыть");
    await view.click("Создать кампанию");
    expect(said(view)).toEqual([]);
    await act(async () => lostAnswer(sent));
    expect(said(view)).toEqual([`Прежняя отправка «Пульт»: ${NOT_CONFIRMED}`]);
    set(view.host.querySelector<HTMLInputElement>('[name="title"]')!, "Иное");
    await act(async () => view.host.querySelector("form")!.requestSubmit());
    expect(said(view)).toEqual([]);
  });

  it("команда не уходила (отмена фразы) — называть нечего", async () => {
    const { port, sent } = deferredPort();
    const view = await mount(SNAPSHOT, null, port);
    await send(view, "Пульт");
    await view.click("Закрыть");
    await act(async () => sent[0]!.reject(new NotSent("cancelled")));
    await view.click("Создать кампанию");
    expect(said(view)).toEqual([]);
  });

  it("исход, названный при открытой форме, в следующей не повторяется", async () => {
    const { port, sent } = deferredPort();
    const view = await mount(SNAPSHOT, null, port);
    await send(view, "Пульт");
    await act(async () => lostAnswer(sent));
    expect(said(view)).toEqual([NOT_CONFIRMED]);
    await view.click("Закрыть");
    await view.click("Создать кампанию");
    expect(said(view)).toEqual([]);
  });
});

describe("выбранный проект не меняется сам (D1057)", () => {
  const options = (view: View) => Array.from(view.select()!.options, (o) => o.textContent);
  const project = (projectId: string, name: string, repository: string | null = null) =>
    ({ projectId, name, rev: 1, bindings: [{ ...binding(`bb-${projectId}`, "here"), repository }] });
  const listed = (...projects: ProjectsSnapshot["projects"]): ProjectsSnapshot => ({ nodes: SNAPSHOT.nodes, projects });

  it("перечень перечитан без выбранного и с новым впереди — выбор и набранное на месте", async () => {
    const view = await mount();
    await view.click("Создать кампанию");
    set(view.host.querySelector<HTMLInputElement>('[name="title"]')!, "Пульт");
    await view.relist(listed(project("p0", "Нулевой"), project("p2", "Второй")));
    expect([view.select()!.value, options(view)]).toEqual(["p1", ["Первый", "Нулевой", "Второй"]]);
    expect(view.host.querySelector<HTMLInputElement>('[name="title"]')!.value).toBe("Пульт");
    await act(async () => view.host.querySelector("form")!.requestSubmit());
    expect(view.created).toEqual(["p1"]);
  });

  it("перечень опустел — форма и выбор остаются", async () => {
    const view = await mount();
    await view.click("Создать кампанию");
    await view.relist(listed());
    expect([view.select()?.value, options(view)]).toEqual(["p1", ["Первый"]]);
  });

  it("одноимённые проекты различимы узлом, адресом и проектом BB", async () => {
    const view = await mount(listed(project("p1", "web", "git.example/a/web"), project("p2", "web"), project("p3", "api")));
    await view.click("Создать кампанию");
    expect(options(view)).toEqual(["web — Локальный узел · git.example/a/web · bb-p1", "web — Локальный узел · bb-p2", "api"]);
  });
});
