// @vitest-environment jsdom
// P4-15: экран «Роли» и «Агенты» на двойнике RosterPort. Литералы — из карточки P4-15 и P6A-10b.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentView } from "../../src/core/application/view/roster-read.ts";
import { readRosterOptions } from "../../src/core/application/view/roster-read.ts";
import type { ModelChoice, RoleView } from "../../src/core/ports/roster.ts";
import type { BoardPort, BoardTask, ProjectsPort, RoleResourcesChange, RosterAnswer, RosterPort, ServerNode } from "../../src/ui/ports.ts";
import { RosterPane } from "../../src/ui/roster/roster-pane.tsx";
import { createUiStore } from "../../src/ui/state/view-state.ts";
import { hearConfirm, resetConfirm } from "../../src/ui/owner/confirm-mode.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROLES: RoleView[] = [{ roleId: "r1", name: "Исполнитель", department: "mechanicus", permissions: ["task.view", "workspace.write"], rev: 1 }];
const MODELS: ModelChoice[] = [{ providerId: "claude-code", modelId: "claude-sonnet-5-6" }];
const agent = (over: Partial<AgentView> = {}): AgentView => ({
  profileId: "pf1", profileRev: 1, name: "Механик-1", slug: "p-1", department: "mechanicus", kind: "specialist", archived: false,
  publishedRevId: null, revisions: [{ id: "rv1", revNo: 1, state: "draft" }],
  current: { roleId: "r1", model: MODELS[0]!, tools: ["result.report", "task.transition"] }, ...over,
});
const NODES: ServerNode[] = [
  { nodeId: "n1", name: null, local: true, admission: "admitted", linkState: "up", confirmedAt: null },
  { nodeId: "n2", name: "Сборочный сервер", local: false, admission: "admitted", linkState: "up", confirmedAt: null },
];
const PROJECTS: Pick<ProjectsPort, "list"> = { list: async () => ({ nodes: NODES, projects: [] }) };

const ok = (id = "pf1", rev = 2): RosterAnswer => ({ ok: true, id, rev });
const no = (code: string, params?: Record<string, string>, retryable = false): RosterAnswer => ({ ok: false, code, retryable, ...(params === undefined ? {} : { params }) });
const WIDENED = ["model:claude-code:claude-sonnet-5-6", "node:n1", "permission:task.view", "permission:workspace.write", "write:."];
const expand = (list: unknown = JSON.stringify(WIDENED)) => no("grant_expand_required", { content_hash: "h1", widened_json: list as string });

interface Call {
  readonly name: "createRole" | "createAgent" | "saveDraft" | "publish" | "setArchived";
  readonly input: unknown;
  readonly expectedRev?: number;
  readonly commandId: string;
}

function portDouble() {
  const now = {
    roles: ROLES as readonly RoleView[] | null | Error, agents: [agent()] as readonly AgentView[] | Error,
    models: MODELS as readonly ModelChoice[] | null, hosts: ["h1", "h2"] as readonly string[] | null,
  };
  const calls: Call[] = [];
  const reads: string[] = [];
  const waiting: { resolve: (answer: RosterAnswer) => void; reject: (error: Error) => void }[] = [];
  const read = <T,>(name: string, value: () => T | Error) => async (): Promise<T> => {
    reads.push(name);
    const got = value();
    if (got instanceof Error) throw got;
    return got;
  };
  const command = (call: Omit<Call, "commandId">, commandId: string) => {
    calls.push({ ...call, commandId });
    return new Promise<RosterAnswer>((resolve, reject) => waiting.push({ resolve, reject }));
  };
  const port: RosterPort = {
    options: read("options", () => readRosterOptions()),
    roles: read("roles", () => now.roles),
    agents: read("agents", () => now.agents),
    models: read("models", () => now.models),
    hosts: read("hosts", () => now.hosts),
    createRole: (input, id) => command({ name: "createRole", input }, id),
    createAgent: (input, id) => command({ name: "createAgent", input }, id),
    saveDraft: (input, expectedRev, id) => command({ name: "saveDraft", input, expectedRev }, id),
    publish: (input, id) => command({ name: "publish", input }, id),
    setArchived: (input, id) => command({ name: "setArchived", input }, id),
  };
  return { port, now, calls, reads, waiting };
}

const roots: Array<{ root: Root; host: HTMLElement }> = [];
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  for (const { root, host } of roots.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
});
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

async function show(double = portDouble(), store = createUiStore(), projects: Pick<ProjectsPort, "list"> | undefined = PROJECTS, board?: BoardPort) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  act(() => root.render(<RosterPane board={board} store={store} port={double.port} projects={projects} />));
  await settle();

  const all = (selector: string) => Array.from(host.querySelectorAll<HTMLElement>(selector));
  const text = () => (host.textContent ?? "").replace(/\u00a0/g, " ");
  const buttons = (name: string) => all("button").filter((b) => b.textContent === name);
  const button = (name: string) => buttons(name)[0]!;
  const click = async (name: string) => {
    act(() => button(name).click());
    await settle();
  };
  /** The control of the label that says `name`: in its own `span` or as its whole text. */
  const field = <T extends HTMLElement = HTMLInputElement>(name: string) =>
    all("label").find((label) => (label.querySelector("span")?.textContent ?? label.textContent) === name)!.querySelector<HTMLElement>("input, select, textarea") as T;
  const put = async (name: string, value: string) => {
    const control = field<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(name);
    const kind = control instanceof HTMLSelectElement ? HTMLSelectElement : control instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(kind.prototype, "value")!.set!.call(control, value);
      control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    });
    await settle();
  };
  const toggle = async (name: string) => {
    act(() => field(name).click());
    await settle();
  };
  const reply = async (answer: RosterAnswer) => {
    act(() => double.waiting.at(-1)!.resolve(answer));
    await settle();
  };
  const drop = async () => {
    act(() => double.waiting.at(-1)!.reject(new Error("ECONNRESET")));
    await settle();
  };
  const revise = async () => {
    act(() => store.setRevision((store.get().revision ?? 1) + 1, false));
    await settle();
  };
  const tab = (name: string) => click(name);
  const off = (name: string) => button(name).getAttribute("aria-disabled") === "true";
  const confirmRows = () => all('[data-part="widened"] li').map((li) => {
    const title = li.querySelector("span")!.title;
    const words = li.querySelector("span")!.textContent!;
    const text = li.textContent!.replace(/\u00a0/g, " ");
    return title && !li.querySelector("code") ? text.replace(words, words + " " + title) : text;
  });
  return { ...double, host, all, text, buttons, button, click, field, put, toggle, reply, drop, revise, tab, off, confirmRows };
}
type View = Awaited<ReturnType<typeof show>>;

/** Открывает вкладку «Агенты» и заполняет нового агента. */
async function newAgent(view: View) {
  await view.tab("Профили");
    await view.click("Новый агент");
  await view.put("Имя агента", "Механик-1");
  await view.put("Роль", "r1");
  await view.put("Модель", "claude-code:claude-sonnet-5-6");
}
async function openAgent(view: View, name = "Механик-1") {
  await view.tab("Профили");
  act(() => view.all('[data-part="list"] button').find((b) => b.textContent!.startsWith(name))!.click());
  await settle();
}

const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TOOLS = ["result.report", "task.transition"];

it("показывает причину отказа, переносит профиль в архив и даёт вернуть его", async () => {
  const view = await show();
  await view.click("В архив");
  expect(view.calls[0]).toEqual({
    name: "setArchived", input: { profileId: "pf1", expectedRev: 1, archived: true }, commandId: expect.stringMatching(UUID7),
  });
  expect(view.off("В архив")).toBe(true);
  await view.click("В архив");
  expect(view.calls).toHaveLength(1);
  await view.reply(no("profile_busy"));
  expect(view.all('[role="alert"]').map((node) => node.textContent)).toEqual([
    "Команда отклонена: у агента есть незавершённая попытка. Дождитесь завершения или остановите её.",
  ]);
  expect(view.all('[data-part="archive"]')).toHaveLength(0);
  await view.click("В архив");
  view.now.agents = [agent({ archived: true, profileRev: 2 })];
  await view.reply({ ok: true, id: "pf1", rev: 2 });
  expect(view.all('[data-part="archive"] button').map((button) => button.querySelector("b")?.textContent)).toEqual(["Механик-1"]);
  await view.click("Вернуть из архива");
  expect(view.calls[2]).toEqual({
    name: "setArchived", input: { profileId: "pf1", expectedRev: 2, archived: false }, commandId: expect.stringMatching(UUID7),
  });
  view.now.agents = [agent({ profileRev: 3 })];
  await view.reply({ ok: true, id: "pf1", rev: 3 });
  expect(view.all('[data-part="archive"]')).toHaveLength(0);
  expect(view.buttons("В архив")).toHaveLength(1);
});

it("отказ архива называет незавершённую заявку, которой нужен профиль", async () => {
  const view = await show();
  await view.click("В архив");
  await view.reply(no("profile_run_required", { campaign: "Обновление каталога" }));
  expect(view.all('[role="alert"]').map((node) => node.textContent)).toEqual([
    "Команда отклонена: профиль нужен незавершённой заявке «Обновление каталога». Опубликуйте замену с той же ролью, моделью и инструментами на этой машине.",
  ]);
});

describe("форма роли", () => {
  const EIGHT = ["Видеть задачи", "Менять файлы рабочей копии", "Запускать команды", "Писать в тред", "Ставить оценку задачи", "Сдавать отчёт о результате", "Править задачи", "Сдавать на проверку"];

  it("права ведомства отмечены по порядку base; запрещённые шаблоном недоступны и названы", async () => {
    const view = await show();
    await view.tab("Роли");
    await view.put("Ведомство", "mechanicus");
    const boxes = view.all('[data-part="rights"] label').map((label) => [label.textContent, label.querySelector("input")!.checked, label.querySelector("input")!.disabled]);
    expect(boxes).toEqual([
      ...EIGHT.map((name) => [name, true, false]),
      ["Принимать работу — запрещено шаблоном ведомства", false, true],
      ["Менять критерии — запрещено шаблоном ведомства", false, true],
    ]);
  });
  it("сохранение — одна команда с выбранными правами; успех после ответа, поле очищено", async () => {
    const view = await show();
    await view.tab("Роли");
    await view.put("Название роли", "  Исполнитель 2 ");
    await view.put("Ведомство", "mechanicus");
    await view.toggle("Запускать команды");
    await view.click("Сохранить роль");
    expect(view.calls).toHaveLength(1);
    expect(view.calls[0]!.input).toStrictEqual({
      name: "Исполнитель 2", department: "mechanicus",
      permissions: ["task.view", "workspace.write", "thread.send", "task.estimate.set", "result.report", "task.update", "review.request"],
    });
    expect(view.calls[0]!.commandId).toMatch(UUID7);
    expect(view.text()).toContain("Отправляется…");
    expect(view.off("Сохранить роль")).toBe(true);
    await view.click("Сохранить роль");
    expect(view.calls).toHaveLength(1);
    await view.reply(ok("r2", 1));
    expect(view.text()).toContain("Сохранено");
    expect(view.field("Название роли").value).toBe("");
  });
  it("прав нет — сохранение недоступно и сказано почему; имени нет — то же", async () => {
    const view = await show();
    await view.tab("Роли");
    await view.put("Ведомство", "mechanicus");
    expect(view.off("Сохранить роль")).toBe(true);
    expect(view.text()).toContain("Введите название от 1 до 80 знаков");
    await view.put("Название роли", "а".repeat(81));
    expect(view.off("Сохранить роль")).toBe(true);
    await view.put("Название роли", "Роль");
    expect(view.off("Сохранить роль")).toBe(false);
    for (const name of EIGHT) await view.toggle(name);
    expect(view.text()).toContain("Выберите хотя бы одно право");
    expect(view.off("Сохранить роль")).toBe(true);
    await view.click("Сохранить роль");
    expect(view.calls).toEqual([]);
  });
  it("отказ сервера — причиной у формы, введённое на месте", async () => {
    const view = await show();
    await view.tab("Роли");
    await view.put("Название роли", "Исполнитель");
    await view.click("Сохранить роль");
    await view.reply(no("role_name_taken"));
    expect(view.text()).toContain("Команда отклонена: роль с таким именем уже есть");
    expect(view.field("Название роли").value).toBe("Исполнитель");
  });
  it("права вне шаблона названы перечнем сервера", async () => {
    const view = await show();
    await view.tab("Роли");
    await view.put("Название роли", "Р");
    await view.click("Сохранить роль");
    await view.reply(no("rights_outside_template", { actions_json: '["budget.raise","review.request"]' }));
    expect(view.text()).toContain("Вне шаблона: budget.raise, review.request");
  });
  it("ответ потерян — «не подтверждён», повтор уходит с тем же command_id; иное содержимое — с новым", async () => {
    const view = await show();
    await view.tab("Роли");
    await view.put("Название роли", "Р");
    await view.click("Сохранить роль");
    await view.drop();
    expect(view.text()).toContain("Результат не подтверждён");
    await view.click("Сохранить роль");
    expect(view.calls[1]!.commandId).toBe(view.calls[0]!.commandId);
    await view.drop();
    await view.put("Название роли", "Р2");
    await view.click("Сохранить роль");
    expect(view.calls[2]!.commandId).not.toBe(view.calls[0]!.commandId);
  });
  it("ответ «исход неизвестен» — не отказ: «не подтверждён», тот же command_id", async () => {
    const view = await show();
    await view.tab("Роли");
    await view.put("Название роли", "Р");
    await view.click("Сохранить роль");
    await view.reply(no("unknown"));
    expect(view.text()).toContain("Результат не подтверждён");
    expect(view.text()).not.toContain("Команда отклонена");
    await view.click("Сохранить роль");
    expect(view.calls[1]!.commandId).toBe(view.calls[0]!.commandId);
  });
  it.each([
    ["окончательный отказ", no("role_name_taken"), false],
    ["временный отказ", no("storage_busy", undefined, true), true],
  ])("%s: тот же ввод повторно — тот же command_id: %s", async (_name, answer, same) => {
    const view = await show();
    await view.tab("Роли");
    await view.put("Название роли", "Р");
    await view.click("Сохранить роль");
    await view.reply(answer);
    await view.click("Сохранить роль");
    expect(view.calls[1]!.commandId === view.calls[0]!.commandId).toBe(same);
  });
});

describe("форма агента", () => {
  it("ровно два флажка инструментов, оба отмечены", async () => {
    const view = await show();
    await view.tab("Профили");
    await view.click("Новый агент");
    const tools = view.all('[data-part="tools"] input');
    expect(tools.map((input) => input.parentElement!.textContent)).toEqual(["Отчёт о результате", "Передача на проверку"]);
    expect(tools.map((input) => (input as HTMLInputElement).checked)).toEqual([true, true]);
    expect(view.all('[data-part="role-resources"]')).toHaveLength(0);
  });
  it("создание — одна команда; успех после ответа и новое чтение списка", async () => {
    const view = await show();
    await newAgent(view);
    await view.click("Сохранить агента");
    expect(view.calls[0]!.input).toStrictEqual({ name: "Механик-1", roleId: "r1", model: { providerId: "claude-code", modelId: "claude-sonnet-5-6" }, tools: TOOLS });
    const reads = view.reads.filter((name) => name === "agents").length;
    await view.reply(ok("pf2", 1));
    expect(view.text()).toContain("Сохранено");
    expect(view.reads.filter((name) => name === "agents").length).toBeGreaterThan(reads);
    expect(view.field("Имя агента").value).toBe("");
  });
  it("без роли или модели — сохранение недоступно", async () => {
    const view = await show();
    await view.tab("Профили");
    await view.click("Новый агент");
    await view.put("Имя агента", "М");
    expect(view.off("Сохранить агента")).toBe(true);
    expect(view.text()).toContain("Заполните имя, роль и модель");
  });
  it.each([["roles"], ["models"]] as const)("%s() отдал null — «Источник не подключён», сохранить и опубликовать нельзя", async (name) => {
    const double = portDouble();
    double.now[name] = null;
    const view = await show(double);
    await view.tab("Профили");
    await view.click("Новый агент");
    expect(view.text()).toContain("Источник не подключён");
    expect(view.off("Сохранить агента")).toBe(true);
    await openAgent(view);
    expect(view.off("Сохранить черновик")).toBe(true);
    expect(view.off("Опубликовать")).toBe(true);
    await view.click("Опубликовать");
    expect(view.calls).toEqual([]);
  });
  it.each([["roles", null], ["models", null], ["roles", "boom"], ["models", "boom"]] as const)(
    "источник %s пропал после выбора (%s) — сохранить нельзя ни нового, ни черновик", async (name, how) => {
      const double = portDouble();
      const view = await show(double);
      await newAgent(view);
      expect(view.off("Сохранить агента")).toBe(false);
      (double.now as Record<string, unknown>)[name] = how === null ? null : new Error(how);
      await view.revise();
      expect(view.off("Сохранить агента")).toBe(true);
      await openAgent(view);
      await view.toggle("Отчёт о результате");
      expect(view.off("Сохранить черновик")).toBe(true);
      await view.click("Сохранить черновик");
      expect(view.calls).toEqual([]);
    });
  it("host_unknown без выбранного host (записей среды нет) — сказано и есть что проверить", async () => {
    const double = portDouble();
    double.now.hosts = [];
    const view = await show(double);
    await newAgent(view);
    await view.click("Сохранить агента");
    await view.reply(no("host_unknown"));
    expect(view.text()).toContain("Хостов с проверенной средой нет");
  });
  it("host_required — выбор host из списка; выбранный уходит новой командой", async () => {
    const view = await show();
    await newAgent(view);
    expect(view.reads).not.toContain("hosts");
    await view.click("Сохранить агента");
    await view.reply(no("host_required"));
    expect(view.text()).toContain("Команда отклонена: не указан хост: выберите его");
    expect(Array.from(view.field<HTMLSelectElement>("Хост").options).map((o) => o.value)).toEqual(["", "h1", "h2"]);
    await view.put("Хост", "h1");
    await view.click("Сохранить агента");
    expect(view.calls[1]!.input).toMatchObject({ hostId: "h1" });
    expect(view.calls[1]!.commandId).not.toBe(view.calls[0]!.commandId);
    await view.reply(no("host_unknown"));
    expect(view.text()).toContain("Команда отклонена: для этого хоста нет проверки среды текущего запуска");
  });
  it.each([[[] as string[]], [null]])("host_required, а хостов %j — сказано, что выбирать не из чего", async (hosts) => {
    const double = portDouble();
    double.now.hosts = hosts;
    const view = await show(double);
    await newAgent(view);
    await view.click("Сохранить агента");
    await view.reply(no("host_required"));
    expect(view.text()).toContain("Хостов с проверенной средой нет");
  });
});

describe("правка черновика", () => {
  const options = (view: View, name: string) => Array.from(view.field<HTMLSelectElement>(name).options).map((one) => one.textContent);

  it("пустой выбор называет нынешние роль и модель; нынешние инструменты видны без флажка", async () => {
    const view = await show();
    await openAgent(view);
    expect(options(view, "Роль")).toEqual(["Оставить: Исполнитель", "Исполнитель"]);
    expect(options(view, "Модель")).toEqual(["Оставить: claude-sonnet-5-6", "claude-code:claude-sonnet-5-6"]);
    expect(view.all('[data-part="tools"] label').map((label) => label.textContent)).toEqual(["Отчёт о результате", "Передача на проверку"]);
    expect(view.all('[data-part="tools"] input:checked')).toHaveLength(2);
  });
  it("изменение инструментов начинается с нынешних; нет ни одного — сказано", async () => {
    const double = portDouble();
    double.now.agents = [agent({ current: { roleId: "r-gone", model: MODELS[0]!, tools: [] } })];
    const view = await show(double);
    await openAgent(view);
    expect(view.text()).toContain("Нынешние инструменты: нет");
    expect(options(view, "Роль")[0]).toBe("Оставить: r-gone");
    expect(view.all('[data-part="tools"] input').map((input) => (input as HTMLInputElement).checked)).toEqual([false, false]);
    await view.toggle("Отчёт о результате");
    await view.click("Сохранить черновик");
    expect(view.calls[0]!.input).toStrictEqual({ profileId: "pf1", tools: ["result.report"] });
  });
  it("нынешний состав неизвестен — сказано, что выбрать всё", async () => {
    const double = portDouble();
    double.now.agents = [agent({ current: null })];
    const view = await show(double);
    await openAgent(view);
    expect(view.text()).toContain("Нынешний состав неизвестен: выберите роль, модель и инструменты");
    expect(options(view, "Роль")[0]).toBe("Не выбрано");
    expect(view.text()).not.toContain("Нынешние инструменты");
  });
  it("expectedRev — profileRev последнего чтения, а не номер ревизии; уходит только изменённое", async () => {
    const double = portDouble();
    double.now.agents = [agent({ profileRev: 2 })];
    const view = await show(double);
    await openAgent(view);
    expect(view.off("Сохранить черновик")).toBe(true);
    expect(view.button("Сохранить черновик").title).toBe("Измените роль, модель или инструменты");
    await view.toggle("Передача на проверку");
    await view.click("Сохранить черновик");
    expect(view.calls[0]).toMatchObject({ name: "saveDraft", expectedRev: 2 });
    expect(view.calls[0]!.input).toStrictEqual({ profileId: "pf1", tools: ["result.report"] });
    double.now.agents = [agent({ profileRev: 3 })];
    await view.reply(ok("pf1", 3));
    await view.toggle("Передача на проверку");
    await view.click("Сохранить черновик");
    expect(view.calls[1]).toMatchObject({ expectedRev: 3 });
  });
  it("роль предлагается только того же ведомства", async () => {
    const double = portDouble();
    double.now.roles = [...ROLES, { roleId: "r9", name: "Аудитор", department: "inquisition", permissions: ["task.view"], rev: 1 }];
    const view = await show(double);
    await openAgent(view);
    expect(Array.from(view.field<HTMLSelectElement>("Роль").options).map((o) => o.value)).toEqual(["", "r1"]);
  });
  it("rev_conflict — своим текстом, список перечитан", async () => {
    const view = await show();
    await openAgent(view);
    await view.put("Роль", "r1");
    await view.click("Сохранить черновик");
    const reads = view.reads.filter((name) => name === "agents").length;
    await view.reply(no("rev_conflict"));
    expect(view.text()).toContain("запись уже изменена кем-то другим: обновите данные и повторите действие");
    expect(view.reads.filter((name) => name === "agents").length).toBeGreaterThan(reads);
  });
});

describe("публикация", () => {
  const INPUT = { profileId: "pf1", revisionId: "rv1", expectedRev: 1 };
  const opened = async (double = portDouble()) => {
    const view = await show(double);
    await openAgent(view);
    await view.click("Опубликовать");
    return view;
  };

  describe("находки QA (T1524): фокус и начало перечня", () => {
    const published = agent({ publishedRevId: "rv1", profileRev: 2, revisions: [{ id: "rv1", revNo: 1, state: "published" }] });
    const section = (view: View) => view.host.querySelector('[data-part="publish"]');
    const press = async (view: View, name: string) => {
      view.button(name).focus();
      await view.click(name);
    };

    it("после публикации без подтверждения фокус остаётся в разделе публикации", async () => {
      const view = await show();
      await openAgent(view);
      await press(view, "Опубликовать");
      view.now.agents = [published];
      await view.reply(ok("pf1", 2));
      expect(view.buttons("Опубликовать")).toEqual([]);
      expect(document.activeElement).toBe(section(view));
    });
    it("после подписи в окне — тоже в разделе публикации", async () => {
      const view = await opened();
      await view.reply(expand());
      view.now.agents = [published];
      await press(view, "Подписать и опубликовать");
      await view.reply(ok("pf1", 2));
      expect(document.activeElement).toBe(section(view));
    });
    it.each([["grant_mismatch"], ["rev_conflict"]])("отказ %s закрывает окно — фокус на «Опубликовать»", async (code) => {
      const view = await opened();
      await view.reply(expand());
      await press(view, "Подписать и опубликовать");
      await view.reply(no(code));
      expect(view.confirmRows()).toEqual([]);
      expect(document.activeElement).toBe(view.button("Опубликовать"));
    });
    it("фокус, ушедший из раздела, ответ не забирает", async () => {
      const view = await show();
      await openAgent(view);
      await press(view, "Опубликовать");
      view.button("Профили").focus();
      view.now.agents = [published];
      await view.reply(ok("pf1", 2));
      expect(document.activeElement).toBe(view.button("Профили"));
    });
    it.each(["Отмена", "Escape", "успех"])("Chrome отдаёт из scrollIntoView Promise — панель не пустеет после «%s» (D1067)", async (how) => {
      const real = HTMLElement.prototype.scrollIntoView;
      HTMLElement.prototype.scrollIntoView = () => Promise.resolve() as unknown as void;
      try {
        const view = await opened();
        await view.reply(expand());
        if (how === "Отмена") await view.click("Отмена");
        if (how === "Escape") {
          act(() => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
        }
        if (how === "успех") {
          view.now.agents = [published];
          await view.click("Подписать и опубликовать");
          await view.reply(ok("pf1", 2));
        }
        expect(view.confirmRows()).toEqual([]);
        expect(view.button("Роли")).toBeDefined();
        expect(view.text()).toContain("Механик-1");
      } finally {
        HTMLElement.prototype.scrollIntoView = real;
      }
    });
    it("окно подтверждения показывается с начала: заголовок и перечень, а не кнопки", async () => {
      const shown: { element: Element; options: unknown }[] = [];
      const real = HTMLElement.prototype.scrollIntoView;
      HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, options?: unknown) {
        shown.push({ element: this, options });
      };
      try {
        const view = await opened();
        await view.reply(expand());
        expect(shown).toHaveLength(1);
        expect(shown[0]!.element.closest('dialog[data-part="decision"]')).not.toBeNull();
        expect(shown[0]!.options).toEqual({ block: "start" });
        expect(shown[0]!.element.querySelector('[role="dialog"] [data-part="widened"]')).not.toBeNull();
        expect(document.activeElement?.textContent).toBe("Отмена");
      } finally {
        HTMLElement.prototype.scrollIntoView = real;
      }
    });
  });

  it("шаг 1 — без grant; до ответа кнопка недоступна, второе нажатие вызова не даёт", async () => {
    const view = await opened();
    expect(view.calls).toHaveLength(1);
    expect(view.calls[0]!.input).toStrictEqual(INPUT);
    expect(view.off("Опубликовать")).toBe(true);
    await view.click("Опубликовать");
    expect(view.calls).toHaveLength(1);
  });
  it("расширение — пять строк подтверждения, ни одна не скрыта, ошибки у формы нет", async () => {
    const view = await opened();
    await view.reply(expand());
    expect(view.confirmRows()).toEqual([
      "Право: Видеть задачи task.view",
      "Право: Менять файлы рабочей копии workspace.write",
      "Запись: вся рабочая копия",
      "Узел: Локальный узел n1",
      "Модель: claude-sonnet-5-6 claude-code:claude-sonnet-5-6",
    ]);
    expect(view.text()).not.toContain("Команда отклонена");
    expect(view.calls).toHaveLength(1);
    expect(document.activeElement?.textContent).toBe("Отмена");
  });
  it("замена одной модели подтверждается так же", async () => {
    const view = await opened();
    await view.reply(expand('["model:claude-code:claude-opus-5-6"]'));
    expect(view.confirmRows()).toEqual(["Модель: claude-opus-5-6 claude-code:claude-opus-5-6"]);
  });
  it("confirm: none — окно без слов о подписи и ключе, кнопка «Опубликовать» (D1193)", async () => {
    hearConfirm({ confirm: "none" });
    try {
      const view = await opened();
      await view.reply(expand());
      const dialog = view.all('[role="dialog"]')[0]!;
      expect(dialog.textContent).toContain("Проверьте всё, что получит агент");
      expect(dialog.textContent).not.toMatch(/(^|[^а-яё])(подпис|подпиш|ключ|фраз|отпечат)/i);
      const publish = Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Опубликовать")!;
      act(() => publish.click());
      await settle();
      expect(view.calls).toHaveLength(2);
    } finally {
      resetConfirm();
    }
  });
  it("после подтверждения — вторая команда с тем же телом, показанным grant и подписью основным ключом", async () => {
    const view = await opened();
    await view.reply(expand());
    await view.click("Подписать и опубликовать");
    expect(view.calls[1]!.input).toStrictEqual({ ...INPUT, grant: { contentHash: "h1", widened: WIDENED }, byOwnerKey: true });
    expect(view.calls[1]!.commandId).not.toBe(view.calls[0]!.commandId);
    await view.reply(ok("pf1", 2));
    expect(view.text()).toContain("Ревизия опубликована");
    expect(view.confirmRows()).toEqual([]);
  });
  it("незнакомая приставка показана как есть и входит в grant", async () => {
    const view = await opened();
    await view.reply(expand('["model:m","node:n1","x-new:1"]'));
    expect(view.confirmRows()).toEqual(["x-new:1 · неизвестный пункт", "Узел: Локальный узел n1", "Модель: m"]);
    await view.click("Подписать и опубликовать");
    expect(view.calls[1]!.input).toMatchObject({ grant: { widened: ["model:m", "node:n1", "x-new:1"] } });
  });
  it("права над своей задачей подписаны; неизвестное право — кодом с пометкой; иной путь и чужой узел — как есть", async () => {
    const view = await opened();
    const list = [
      "node:n2", "node:n9", "permission:result.report", "permission:review.request", "permission:task.update", "permission:x.new", "write:src/ui",
    ];
    await view.reply(expand(JSON.stringify(list)));
    expect(view.confirmRows()).toEqual([
      "Право: Сдавать отчёт о результате result.report · только своя задача",
      "Право: Сдавать на проверку review.request · только своя задача",
      "Право: Править задачи task.update · только своя задача",
      "Право: x.new · неизвестное право",
      "Запись: src/ui",
      "Узел: Сборочный сервер n2",
      "Узел: n9 · узла нет в списке проектов",
    ]);
    await view.click("Подписать и опубликовать");
    expect(view.calls[1]!.input).toStrictEqual({ ...INPUT, grant: { contentHash: "h1", widened: list }, byOwnerKey: true });
  });
  it("перечень репетиции (T1510) целиком: у каждого из 16 пунктов слова; важное первым; подписывается перечень сервера", async () => {
    const NODE = "dedfef2d-7eb8-42cd-8816-3962b09857e5";
    // tasks/T1510/run-1/client.log, дословно.
    const list = [
      "change_requirements:forbid", "delivery:either", "host:host_dqbhg4b4y8", "isolation:profile:advisory", "isolation:requires_enforced:false",
      "model.reasoning:default", "model.session:{}", "model:claude-code:claude-sonnet-5-6", `node:${NODE}`, "permission:result.report",
      "permission:review.request", "permission:task.update", "permission:task.view", "project:*", "workspace:worktree", "write:.",
    ];
    const view = await opened();
    await view.reply(expand(JSON.stringify(list)));
    expect(view.confirmRows()).toEqual([
      "Право: Сдавать отчёт о результате result.report · только своя задача",
      "Право: Сдавать на проверку review.request · только своя задача",
      "Право: Править задачи task.update · только своя задача",
      "Право: Видеть задачи task.view",
      "Изменение требований: запрещено change_requirements:forbid",
      "Проекты: все project:*",
      "Изоляция: рекомендательная, процесс агента может обойти запреты isolation:profile:advisory",
      "Принудительная изоляция не требуется isolation:requires_enforced:false",
      "Запись: вся рабочая копия",
      "Рабочее место: отдельная рабочая копия проекта workspace:worktree",
      "Хост: host_dqbhg4b4y8",
      `Узел: ${NODE} · узла нет в списке проектов`,
      "Модель: claude-sonnet-5-6 claude-code:claude-sonnet-5-6",
      "Уровень рассуждений модели: по умолчанию model.reasoning:default",
      "Параметры сессии модели: не заданы model.session:{}",
      "Инструменты MCP: доставка любым способом delivery:either",
    ]);
    await view.click("Подписать и опубликовать");
    expect(view.calls[1]!.input).toStrictEqual({ ...INPUT, grant: { contentHash: "h1", widened: list }, byOwnerKey: true });
  });
  it("остальные виды, которые собирает сервер, тоже словами; незнакомое значение известного вида — кодом с пометкой", async () => {
    const list = [
      "accept:task.accept", "approvals:-owner", "command:npm test", "constraints:-no_push", "env:-gvm", "env:gvm", "flag:create_tasks",
      "hosts:empty", "isolation:profile:enforced", "isolation:requires_enforced:true", "knowledge:org:o1", "limit:budget.wall_ms",
      "limit:new.thing", "mcp:g1", "model.dev_policy:imperium_dev_scheme", "model.reasoning:high", 'model.session:{"a":1}',
      "net.policy:p1", "net:*", "net:example.org", "project:p-77", "reviewer_of:mechanicus", "skill:s1", "stop_rules:-owner_stop", "team:t1",
      "workspace:moon",
    ];
    const view = await opened();
    await view.reply(expand(JSON.stringify(list)));
    expect(view.confirmRows()).toEqual([
      "limit:new.thing · неизвестный пункт",
      "workspace:moon · неизвестный пункт",
      "Принимает операции: task.accept accept:task.accept",
      "Снято согласование: owner approvals:-owner",
      "Снято ограничение инструкций: no_push constraints:-no_push",
      "Снято требование среды: gvm env:-gvm",
      "Может создавать задачи flag:create_tasks",
      "Предел поднят или снят: время прогона limit:budget.wall_ms",
      "Снято правило остановки: owner_stop stop_rules:-owner_stop",
      "Проект: p-77 project:p-77",
      "Изоляция: принудительная isolation:profile:enforced",
      "Требуется принудительная изоляция isolation:requires_enforced:true",
      "Разрешённая команда: npm test command:npm test",
      "Знания организации: o1 knowledge:org:o1",
      "Инструмент MCP: g1 mcp:g1",
      "Политика сети: p1 net.policy:p1",
      "Сеть: любые адреса net:*",
      "Сеть: example.org net:example.org",
      "Проверяет ведомство: Механикус reviewer_of:mechanicus",
      "Навык: s1 skill:s1",
      "Состав: t1 team:t1",
      "Вид среды: gvm env:gvm",
      "Хосты: не заданы hosts:empty",
      "Политика разработки модели: imperium_dev_scheme model.dev_policy:imperium_dev_scheme",
      "Уровень рассуждений модели: high model.reasoning:high",
      'Параметры сессии модели: {"a":1} model.session:{"a":1}',
    ]);
  });
  it.each([
    ["порт проектов не подан", undefined],
    ["проекты не прочитаны", { list: async () => { throw new Error("boom"); } }],
  ])("%s — узел назван идентификатором, перечень полный", async (_name, projects) => {
    const view = await show(portDouble(), createUiStore(), projects ?? ({ list: () => new Promise<never>(() => {}) }));
    await openAgent(view);
    await view.click("Опубликовать");
    await view.reply(expand('["node:n1"]'));
    expect(view.confirmRows()).toEqual(["Узел: n1"]);
  });
  it.each([['{"a":1}'], ['["a","a"]'], ['[""]'], ["[1]"], ["не json"], [undefined]])("перечень %j не разобран — подтверждения нет", async (list) => {
    const view = await opened();
    await view.reply(no("grant_expand_required", list === undefined ? { content_hash: "h1" } : { content_hash: "h1", widened_json: list }));
    expect(view.text()).toContain("Перечень подтверждения не разобран, публикация закрыта");
    expect(view.buttons("Подписать и опубликовать")).toEqual([]);
    expect(view.calls).toHaveLength(1);
  });
  it("отмена и Escape закрывают перечень без команды", async () => {
    const view = await opened();
    await view.reply(expand());
    await view.click("Отмена");
    expect(view.confirmRows()).toEqual([]);
    await view.click("Опубликовать");
    await view.reply(expand());
    act(() => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(view.confirmRows()).toEqual([]);
    expect(view.calls).toHaveLength(2);
  });
  it.each([
    ["proof_ttl_too_long", "срок подтверждения для административной операции больше 10 минут"],
  ])("%s приходит причиной отказа права: названа, перечень на месте, сама команда не повторяется", async (reason, said) => {
    const view = await opened();
    await view.reply(expand());
    await view.click("Подписать и опубликовать");
    await view.reply(no("permission_denied", { reason }));
    expect(view.text()).toContain(said);
    expect(view.confirmRows()).toHaveLength(5);
    expect(view.calls).toHaveLength(2);
    await view.click("Подписать и опубликовать");
    expect(view.calls[2]!.input).toStrictEqual(view.calls[1]!.input);
    expect(view.calls[2]!.commandId).not.toBe(view.calls[1]!.commandId);
  });
  it("grant_mismatch — причина, перечень закрыт, шаг 1 только по нажатию", async () => {
    const view = await opened();
    await view.reply(expand());
    await view.click("Подписать и опубликовать");
    await view.reply(no("grant_mismatch"));
    expect(view.text()).toContain("подтверждённый перечень не совпадает с ревизией: проверьте его заново");
    expect(view.confirmRows()).toEqual([]);
    expect(view.calls).toHaveLength(2);
    await view.click("Опубликовать");
    expect(view.calls[2]!.input).toStrictEqual(INPUT);
  });
  it("агент изменён после перечня — подтверждать нечего, устаревшее названо своим текстом", async () => {
    const view = await opened();
    await view.reply(expand());
    view.now.agents = [agent({ profileRev: 2 })];
    await view.revise();
    expect(view.text()).toContain("Агент изменился, перечень устарел: нажмите «Опубликовать» ещё раз");
    expect(view.buttons("Подписать и опубликовать")).toEqual([]);
  });
  it("подпись отменена — сказано, перечень на месте", async () => {
    const view = await opened();
    await view.reply(expand());
    await view.click("Подписать и опубликовать");
    await view.reply(no("cancelled", undefined, true));
    expect(view.text()).toContain("Подпись отменена: ничего не отправлено");
    expect(view.confirmRows()).toHaveLength(5);
  });
  it("ответ на подтверждение потерян — повтор с тем же command_id", async () => {
    const view = await opened();
    await view.reply(expand());
    await view.click("Подписать и опубликовать");
    await view.drop();
    expect(view.text()).toContain("Результат не подтверждён");
    await view.click("Подписать и опубликовать");
    expect(view.calls[2]!.commandId).toBe(view.calls[1]!.commandId);
  });
  it.each([
    ['["model.model_id"]', "Не прошли проверку: model.model_id"],
    ['{"x":1}', "Команда отклонена: ревизия не прошла проверку"],
  ])("validation_failed с paths_json %s — «%s»", async (paths, said) => {
    const view = await opened();
    await view.reply(no("validation_failed", { paths_json: paths }));
    expect(view.text()).toContain(said);
  });
  it("опубликованная ревизия — черновика нет, публиковать нечего; архивный агент не правится", async () => {
    const double = portDouble();
    double.now.agents = [agent({ publishedRevId: "rv1", revisions: [{ id: "rv1", revNo: 1, state: "published" }] }), agent({ profileId: "pf2", name: "Старый", archived: true })];
    const view = await show(double);
    await openAgent(view);
    expect(view.text()).toContain("Черновика нет: публиковать нечего");
    expect(view.buttons("Опубликовать")).toEqual([]);
    await openAgent(view, "Старый");
    expect(view.buttons("Опубликовать")).toEqual([]);
    expect(view.buttons("Сохранить черновик")).toEqual([]);
  });
});

describe("раздел: чтения, состояния и клавиатура", () => {
  it("открытие, вкладки и выбор строки — только чтения", async () => {
    const view = await show();
    await openAgent(view);
    await view.tab("Роли");
    act(() => view.all('[data-part="list"] button')[0]!.click());
    await settle();
    expect(view.calls).toEqual([]);
    expect(view.text()).toContain("Видеть задачи, Менять файлы рабочей копии");
  });
  it("вкладки переключаются стрелками, выбранная названа", async () => {
    const view = await show();
    const tabs = () => view.all('[role="tab"]').map((t) => [t.textContent, t.getAttribute("aria-selected"), t.tabIndex]);
    expect(tabs()).toEqual([["Профили", "true", 0], ["Роли", "false", -1]]);
    act(() => view.button("Профили").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })));
    await settle();
    expect(tabs()).toEqual([["Профили", "false", -1], ["Роли", "true", 0]]);
    expect(document.activeElement).toBe(view.button("Роли"));
  });
  it("пустые списки названы", async () => {
    const double = portDouble();
    double.now.roles = [];
    double.now.agents = [];
    const view = await show(double);
    await view.tab("Роли");
    expect(view.text()).toContain("Ролей пока нет");
    await view.tab("Профили");
    expect(view.text()).toContain("Агентов пока нет");
  });
  it("список не прочитан — сказано и есть «Повторить»", async () => {
    const double = portDouble();
    double.now.agents = new Error("boom");
    const view = await show(double);
    await view.tab("Профили");
    expect(view.text()).toContain("Агенты не прочитаны");
    double.now.agents = [agent()];
    await view.click("Повторить");
    expect(view.text()).toContain("Механик-1");
  });
  it("агент в списке: ведомство, что опубликовано и какой черновик", async () => {
    const double = portDouble();
    double.now.agents = [agent({ publishedRevId: "rv1", revisions: [{ id: "rv2", revNo: 2, state: "draft" }, { id: "rv1", revNo: 1, state: "published" }] })];
    const view = await show(double);
    await view.tab("Профили");
    const row = view.all('[data-part="list"] button')[0]!.textContent!;
    for (const part of ["Механик-1", "Механикус", "Версия 1", "Черновик 2"]) expect(row).toContain(part);
  });
});

it("первый профиль открыт, несохранённые изменения исключают публикацию старого черновика", async () => {
  const view = await show();
  expect(view.button("Профили").getAttribute("aria-selected")).toBe("true");
  expect(view.off("Опубликовать")).toBe(false);
  await view.toggle("Передача на проверку");
  expect(view.off("Опубликовать")).toBe(true);
  await view.click("Опубликовать");
  expect(view.calls).toEqual([]);
});

it("занятость учитывает только работу, при неполном чтении или ошибке отметки нет", async () => {
  const running: BoardTask = {
    taskId: "t1", title: "Тест", rev: 1, project: { id: "p", name: "Почта" }, campaign: { id: "c", title: "Задачи" },
    priority: 1, phase: "work", stageName: null, availability: "runnable", blockReason: null, assignee: { profileId: "pf1", name: "Механик" },
    attempt: { attemptNo: 1, nodeId: "n", hostId: null, executionState: "running" }, reviewComplete: null,
    evidenceComplete: false, lastEvent: null, requirementCodes: [],
  };
  let mode = "full";
  const view = await show(portDouble(), createUiStore(), PROJECTS, { load: async () => {
    if (mode === "failed") throw new Error("offline");
    return { nodes: [], tasks: [running, { ...running, taskId: "t2" }, { ...running, taskId: "t3", phase: "accepted" }],
      notice: { totalTasks: mode === "partial" ? 9 : null, corruptTasks: mode === "corrupt" ? 1 : 0, corruptEvents: 0 } };
  } });
  expect(view.text()).toContain("Работает: 2");
  await view.toggle("Передача на проверку");
  expect(view.off("Сохранить черновик")).toBe(false);
  for (mode of ["failed", "corrupt", "partial"]) {
    await view.revise();
    expect(view.text()).not.toContain("Работает:");
  }
});

describe("сохранность ввода и публикация", () => {
  it("другой профиль, создание и роли сохраняют правки до явной отмены", async () => {
    const double = portDouble();
    double.now.agents = [agent(), agent({ profileId: "other", name: "Другой" })];
    const view = await show(double);
    await view.toggle("Передача на проверку");
    await openAgent(view, "Другой");
    expect(view.field("Передача на проверку").checked).toBe(true);
    expect(view.all('[data-part="list"] button')[0]?.textContent).toContain("Не сохранено");
    await newAgent(view);
    await view.tab("Роли");
    await view.put("Название роли", "Инженер");
    await view.put("Ведомство", "mechanicus");
    await view.toggle("Запускать команды");
    await openAgent(view);
    expect(view.field("Передача на проверку").checked).toBe(false);
    expect(view.off("Опубликовать")).toBe(true);
    await view.click("Отмена");
    expect(view.field("Передача на проверку").checked).toBe(true);
    expect(view.off("Опубликовать")).toBe(false);
    await view.click("Новый агент");
    expect(view.field("Имя агента").value).toBe("Механик-1");
    expect(view.field("Роль").value).toBe("r1");
    await view.click("Отмена");
    await view.tab("Роли");
    expect(view.field("Название роли").value).toBe("Инженер");
    expect(view.field("Запускать команды").checked).toBe(false);
    await view.click("Отмена");
    expect(view.field("Название роли").value).toBe("");
    await view.tab("Профили");
    await view.click("Новый агент");
    expect(view.field("Имя агента").value).toBe("");
    expect(view.calls).toEqual([]);
  });

  it("первый выбор закреплён и сохраняется при перечитывании и смене вкладки", async () => {
    const view = await show();
    view.now.agents = [agent({ profileId: "a", name: "Аколит" }), agent()];
    await view.revise();
    expect(view.all('[data-part="profile"] h4')[0]?.textContent).toBe("Механик-1");
    await view.tab("Роли");
    await view.tab("Профили");
    expect(view.all('[data-part="profile"] h4')[0]?.textContent).toBe("Механик-1");
  });

  it("позднее сохранение не стирает следующие изменения", async () => {
    const view = await show();
    await view.toggle("Передача на проверку");
    await view.click("Сохранить черновик");
    await view.toggle("Отчёт о результате");
    await view.reply(ok());
    expect(view.field("Отчёт о результате").checked).toBe(false);
    expect(view.off("Опубликовать")).toBe(true);
    await view.click("Сохранить черновик");
    expect(view.calls[1]?.input).toEqual({ profileId: "pf1", tools: [] });
    await view.tab("Роли");
    await view.reply(ok());
    await view.tab("Профили");
    expect(view.text()).not.toContain("Не сохранено");
  });

  it("новое имя при отправке сохраняется после перехода и ответа", async () => {
    const view = await show();
    await newAgent(view);
    await view.click("Сохранить агента");
    await view.put("Имя агента", "Второй");
    await view.tab("Роли");
    await view.reply(ok());
    await view.tab("Профили");
    expect(view.field("Имя агента").value).toBe("Второй");
  });

  it("скрытый раздел не блокирует BB, при возврате видны оба провайдера и работает cancel", async () => {
    const view = await show();
    await view.click("Опубликовать");
    view.host.hidden = true;
    await view.reply(expand('["model:acp-other:sonnet","model:claude-code:sonnet"]'));
    expect(view.all('[role="dialog"]')).toHaveLength(0);
    view.host.hidden = false;
    await settle();
    const modal = view.all("dialog")[0]!;
    expect(modal.textContent).toContain("acp-other:sonnet");
    expect(modal.textContent).toContain("claude-code:sonnet");
    act(() => { modal.dispatchEvent(new Event("cancel", { cancelable: true })); });
    expect(view.all("dialog")).toHaveLength(0);
    expect(view.calls).toHaveLength(1);
  });

  it("другая версия при той же ревизии профиля исключает подтверждение", async () => {
    const view = await show();
    await view.click("Опубликовать");
    view.now.agents = [agent({ revisions: [{ id: "rv2", revNo: 2, state: "draft" }] })];
    await view.reply(expand());
    expect(view.text()).toContain("перечень устарел");
    expect(view.all("dialog")).toHaveLength(0);
  });

  it.each([["agents","Агенты не прочитаны"],["roles","Роли не прочитаны"],["models","Не удалось загрузить модели"]])("ошибка %s названа и блокирует публикацию", async (source, message) => {
    const view = await show();
    Object.assign(view.now, { [source]: new Error("offline") });
    await view.revise();
    expect(view.text()).toContain(message);
    expect(view.off("Опубликовать")).toBe(true);
    await view.click("Опубликовать");
    expect(view.calls).toEqual([]);
  });
});

describe("выбранный профиль после обновления", () => {
  const other = agent({ profileId: "other", name: "Другой" });

  it("архив разрешает отменить только свои правки и не даёт опубликовать", async () => {
    const double = portDouble();
    double.now.agents = [agent(), other];
    const view = await show(double);
    await view.toggle("Передача на проверку");
    await openAgent(view, "Другой");
    await view.toggle("Отчёт о результате");
    view.now.agents = [agent(), { ...other, archived: true }];
    await view.revise();
    const card = () => view.all('[data-part="main"]')[0]!;
    expect(card().textContent).toContain("Не сохранено");
    expect(view.buttons("Сохранить черновик")).toHaveLength(0);
    expect(view.buttons("Опубликовать")).toHaveLength(0);
    await view.click("Отмена");
    expect(card().textContent).not.toContain("Не сохранено");
    expect(view.buttons("Отмена")).toHaveLength(0);
    await openAgent(view);
    expect(view.field("Передача на проверку").checked).toBe(false);
    expect(view.calls).toEqual([]);
  });

  it("удаление выбранного агента не выбирает соседнего даже после смены вкладки", async () => {
    const view = await show();
    await view.toggle("Передача на проверку");
    view.now.agents = [other];
    await view.revise();
    await view.tab("Роли");
    await view.tab("Профили");
    expect(view.text()).toContain("Этого агента больше нет");
    expect(view.all('[data-part="profile"], [aria-current="true"], [data-part="main"] form')).toHaveLength(0);
    expect((view.all('[data-part="compact"]')[0] as HTMLSelectElement).value).toBe("");
    expect(view.buttons("Опубликовать")).toHaveLength(0);
    await openAgent(view, "Другой");
    expect(view.all('[data-part="profile"] h4')[0]?.textContent).toBe("Другой");
    expect(view.field("Передача на проверку").checked).toBe(true);
    expect(view.calls).toEqual([]);
  });

  it("исчез последний профиль — форма появляется только после «Новый агент»", async () => {
    const view = await show();
    view.now.agents = [];
    await view.revise();
    expect(view.text()).toContain("Этого агента больше нет");
    expect(view.buttons("Сохранить агента")).toHaveLength(0);
    await view.click("Новый агент");
    expect(view.field("Имя агента").value).toBe("");
    expect(view.text()).not.toContain("Этого агента больше нет");
  });
});

describe("модели исполнителей А3", () => {
  const other = { providerId: "other", modelId: "claude-sonnet-5-6" };
  it("в новом профиле и черновике видны все модели, но выбрать можно только поддерживаемую", async () => {
    const double = portDouble();
    double.now.models = [other, ...MODELS];
    const view = await show(double);
    await openAgent(view);
    for (const create of [false, true]) {
      if (create) await view.click("Новый агент");
      const field = view.field<HTMLSelectElement>("Модель");
      expect(Array.from(field.options, o => [o.value, o.disabled])).toEqual([
        ["", false], ["claude-code:claude-sonnet-5-6", false], ["other:claude-sonnet-5-6", true],
      ]);
      expect(field.querySelector("optgroup")?.label).toBe("Пока не умеют сдавать работу в Империуме");
    }
  });
  it("сохранённая неподдерживаемая модель — подсказка и запрет публикации", async () => {
    const double = portDouble();
    double.now.agents = [agent({ current: { roleId: "r1", model: other, tools: [] } })];
    const view = await show(double);
    await openAgent(view);
    expect(view.text()).toContain("Выберите модель поддерживаемого поставщика");
    expect(view.off("Опубликовать")).toBe(true);
    await view.click("Опубликовать");
    expect(view.calls).toEqual([]);
  });
});

it("у архивного агента нельзя исправить модель — назван доступный выход", async () => {
  const double = portDouble();
  double.now.agents = [agent({ archived: true, current: { roleId: "r1", model: { providerId: "other", modelId: "X" }, tools: [] } })];
  const view = await show(double);
  await openAgent(view);
  expect(view.text()).not.toContain("Выберите модель поддерживаемого поставщика");
  expect(view.text()).not.toContain("Нужна другая модель");
  expect(view.buttons("Вернуть из архива")).toHaveLength(1);
});

it("в новом профиле и черновике открывает выбор для роли и явно снимает сохранённый сервер", async () => {
  const double = portDouble();
  const saves: unknown[] = [];
  Object.assign(double.port, {
    roleResources: async (roleId: string) => ({
      roleId, selected: { skills: [], servers: [{ pluginId: "docs", serverId: "local" }] },
      skills: [], servers: [], serversAvailable: false,
    }),
    setRoleResources: async (input: unknown) => { saves.push(input); return ok("r1", 0); },
  });
  const view = await show(double);
  await view.tab("Профили");
  const open = async () => {
    const summary = view.all("summary").find((item) => item.textContent === "Для всей роли");
    expect(summary).toBeDefined();
    act(() => summary!.click());
    await settle();
  };
  await open();
  expect(view.text()).toContain("BB может показывать агенту и другие инструменты и навыки");
  expect(view.text()).toContain("docs · local");
  expect(view.text()).toContain("Подключения агентов недоступны");
  await view.click("Снять docs · local");
  await view.click("Сохранить для роли");
  expect(saves).toEqual([{ roleId: "r1", skills: [], servers: [], expected: {
    skills: [], servers: [{ pluginId: "docs", serverId: "local" }],
  } }]);
  await view.click("Новый агент");
  await view.put("Роль", "r1");
  await open();
  expect(view.text()).toContain("docs · local");
});

async function roleSettings(input: {
  readonly delayRead?: boolean;
  readonly refuse?: boolean;
} = {}) {
  const double = portDouble();
  const calls: RoleResourcesChange[] = [];
  let skills = ["исходный"];
  let reads = 0;
  Object.assign(double.port, {
    roleResources: async (roleId: string) => {
      reads += 1;
      if (input.delayRead && reads > 1) return new Promise(() => undefined);
      return {
        roleId, skills: ["исходный", "первый", "второй"].map((name) => ({ name, scope: "bb-user", pluginId: null })),
        selected: { skills, servers: [] }, servers: [], serversAvailable: true,
      };
    },
    setRoleResources: async (change: RoleResourcesChange) => {
      calls.push(change);
      if (input.refuse || JSON.stringify(change.expected.skills) !== JSON.stringify(skills)) return no("settings_changed");
      skills = change.skills;
      return ok("r1", 0);
    },
  });
  const view = await show(double);
  await view.tab("Профили");
  const flip = async () => {
    const summary = view.all("summary").find((item) => item.textContent === "Для всей роли")!;
    act(() => summary.click());
    await settle();
  };
  await flip();
  return { view, calls, flip };
}

it("вторая правка роли учитывает уже сохранённое при незавершённом чтении", async () => {
  const { view, calls } = await roleSettings({ delayRead: true });
  await view.toggle("первый");
  await view.click("Сохранить для роли");
  expect(view.text()).toContain("Снять первый");
  await view.toggle("второй");
  await view.click("Сохранить для роли");
  expect(calls).toEqual([
    { roleId: "r1", skills: ["исходный", "первый"], servers: [], expected: { skills: ["исходный"], servers: [] } },
    { roleId: "r1", skills: ["исходный", "первый", "второй"], servers: [], expected: { skills: ["исходный", "первый"], servers: [] } },
  ]);
  expect(view.text()).not.toContain("выбор для роли изменился");
});

it("сообщение «Сохранено» исчезает с новой правкой роли", async () => {
  const { view } = await roleSettings();
  await view.toggle("первый");
  await view.click("Сохранить для роли");
  expect(view.text()).toContain("Сохранено");
  await view.toggle("второй");
  expect(view.text()).not.toContain("Сохранено");
});

it("успешное перечитывание выбора роли снимает прежний отказ", async () => {
  const { view, flip } = await roleSettings({ refuse: true });
  await view.toggle("первый");
  await view.click("Сохранить для роли");
  expect(view.text()).toContain("выбор для роли изменился");
  await flip();
  await flip();
  expect(view.text()).toContain("Снять исходный");
  expect(view.text()).not.toContain("выбор для роли изменился");
});

it("показывает предыдущую версию роли, удалённое sql и позволяет выбрать v1", async () => {
  const double = portDouble();
  const v1 = { roleId: "r1", name: "Исполнитель", department: "mechanicus", permissions: ["task.view"],
    version: 1, hash: "v1", duties: "", instructions: "", selected: { skills: ["sql"], servers: [] } };
  const v2 = { ...v1, version: 2, hash: "v2", duties: "Проверь крайние сроки", instructions: "Приведи два примера" };
  const v3 = { ...v2, version: 3, hash: "v3", selected: { skills: [], servers: [] } };
  double.port.roleDetails = async () => ({
    roleId: "r1", skills: [], servers: [], serversAvailable: true, selected: v3.selected,
    currentVersion: v3, versions: [v3, v2, v1], typicalDuties: [],
  });
  double.port.saveRole = async () => ok("r1", 4);
  const view = await show(double);
  await view.tab("Роли");
  act(() => view.all('[data-part="list"] button')[0]!.click());
  await settle();
  expect(view.text()).toContain("− sql");
  expect(view.all("[data-part=role-diff] li").map((row) => row.textContent)).toEqual(["− sql"]);
  await view.put("Сравнить с версией", "1");
  expect(view.all("[data-part=role-diff] li").map((row) => row.textContent)).toEqual(["+ Проверь крайние сроки", "+ Приведи два примера", "− sql"]);
});

it("показывает отличия черновика профиля по модели, узлу, правам и инструментам", async () => {
  const double = portDouble();
  double.now.agents = [agent({
    publishedRevId: "rv1", revisions: [{ id: "rv2", revNo: 2, state: "draft" }, { id: "rv1", revNo: 1, state: "published" }],
    comparison: {
      published: { model: { providerId: "claude-code", modelId: "claude-opus-5-6" }, nodes: ["n1"], permissions: ["task.view"], tools: ["result.report"] },
      draft: { model: { providerId: "codex", modelId: "gpt-6" }, nodes: ["n2"], permissions: ["task.view", "task.update"], tools: ["task.transition"] },
    },
  })];
  const view = await show(double);
  await openAgent(view);
  expect(view.all("[data-part=profile-diff] li").map((row) => row.textContent)).toEqual([
    "− claude-code / claude-opus-5-6", "+ codex / gpt-6", "− Локальный узел", "+ Сборочный сервер", "+ Править задачи", "− Отчёт о результате", "+ Передача на проверку",
  ]);
});

it("сохраняет тексты и выбор одной командой, открывает копию и показывает пропуск сервера", async () => {
  const double = portDouble();
  const saved: unknown[] = [];
  const copied: unknown[] = [];
  const old = { roleId: "r1", name: "Исполнитель", department: "mechanicus", permissions: ["task.view"],
    version: 1, hash: "test-hash", duties: "", instructions: "", selected: { skills: ["sql"], servers: [] } };
  let current = old;
  const copy = { ...old, roleId: "copy", name: "Исполнитель — копия",
    copiedFrom: { roleId: "r1", version: 2, skippedServers: [{ pluginId: "docs", serverId: "local" }] } };
  double.port.roleDetails = async (roleId) => {
    const currentVersion = roleId === "copy" ? copy : current;
    return { roleId, skills: [], servers: [], serversAvailable: true, selected: currentVersion.selected,
      currentVersion, versions: currentVersion.version === 2 ? [currentVersion, old] : [currentVersion], typicalDuties: [] };
  };
  double.port.saveRole = async (input) => {
    saved.push(input);
    current = { ...old, version: 2, duties: "Проверь крайние сроки", instructions: "Приведи два примера", selected: { skills: [], servers: [] } };
    return ok("r1", 2);
  };
  double.port.copyRole = async (input) => {
    copied.push(input);
    double.now.roles = [...ROLES, { roleId: "copy", name: "Исполнитель — копия", department: "mechanicus", permissions: ["task.view"], rev: 1 }];
    return ok("copy", 1);
  };
  const view = await show(double);
  await view.tab("Роли");
  act(() => view.all('[data-part="list"] button')[0]!.click());
  await settle();
  await view.put("Обязанности роли", "Проверь крайние сроки");
  await view.put("Инструкции роли", "Приведи два примера");
  const resources = view.all('[data-part="role-resource-catalog"]');
  expect(resources.map((detail) => (detail as HTMLDetailsElement).open)).toEqual([false]);
  expect(view.all('[data-part="role-resource-summary"]')[0]?.textContent).toContain("sql");
  expect(view.button("Сохранить роль").compareDocumentPosition(resources[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(4);
  act(() => { (resources[0] as HTMLDetailsElement).open = true; });
  await view.click("Снять sql");
  await view.click("Сохранить роль");
  expect(saved).toEqual([{ roleId: "r1", expectedVersion: 1, duties: "Проверь крайние сроки",
    instructions: "Приведи два примера", selected: { skills: [], servers: [] } }]);
  await view.click("Копировать роль");
  expect(copied).toEqual([{ roleId: "r1", expectedVersion: 2 }]);
  expect(view.all("[data-part=main] h4")[0]?.textContent).toBe("Исполнитель — копия");
  expect(view.text()).toContain("Пропущенные при копировании серверы MCP: docs · local");
});

it("показывает выбранные, ищет по большому каталогу и предлагает исходный набор без записи до сохранения", async () => {
  const double = portDouble();
  const saved: unknown[] = [];
  const current = { roleId: "r1", name: "Исполнитель", department: "mechanicus", permissions: ["task.view"],
    version: 3, hash: "test-hash", duties: "Мой порядок работы", instructions: "", strict: false, builtins: ["Read"] as const,
    selected: { skills: ["мой-навык"], servers: [] } };
  double.port.roleDetails = async () => ({
    roleId: "r1", currentVersion: { ...current, builtins: ["Read"] }, selected: current.selected,
    versions: [], typicalDuties: [], servers: [], serversAvailable: true, missing: ["мой-навык"], startupTokens: 12345,
    latestToolset: { state: "full", missing: ["нет-на-машине"], reason: "toolset_workspace_unavailable" },
    skills: Array.from({ length: 173 }, (_, n) => ({ name: `навык-${n + 1}`, scope: "bb-user", pluginId: null })),
    defaultToolset: { skills: ["test-driven-development"], servers: [], strict: true, builtins: ["Glob", "Read"], bridge: [] },
  });
  double.port.saveRole = async input => { saved.push(input); return ok("r1", 4); };
  const view = await show(double);
  await view.tab("Роли");
  act(() => view.all('[data-part="list"] button')[0]!.click());
  await settle();
  act(() => { (view.all('[data-part="role-resource-catalog"]')[0] as HTMLDetailsElement).open = true; });
  expect(view.text()).toContain("нет в BB");
  expect(view.text().replace(/\s/gu, " ")).toContain("12 345");
  expect(view.text()).toContain("BB не подготовил рабочую копию");
  expect(view.text()).toContain("В последней карточке отсутствовали: нет-на-машине");
  expect(view.text()).not.toContain("навык-173");
  await view.put("Поиск навыков", "навык-173");
  expect(view.field<HTMLInputElement>("навык-173")).toBeTruthy();
  expect(view.text()).not.toContain("навык-172");
  await view.click("Подставить исходный набор");
  expect(saved).toEqual([]);
  expect(view.field<HTMLInputElement>("Только выбранное").checked).toBe(true);
  await view.click("Сохранить роль");
  expect(saved).toEqual([{ roleId: "r1", expectedVersion: 3, duties: "Мой порядок работы", instructions: "",
    strict: true, builtins: ["Glob", "Read"], bridge: [], selected: { skills: ["test-driven-development"], servers: [] } }]);
});


it("показывает новые навыки BB при повторном открытии и по кнопке, сохраняя черновик", async () => {
  const double = portDouble();
  const currentVersion = {
    roleId: "r1", name: "Исполнитель", department: "mechanicus", permissions: ["task.view"],
    version: 3, hash: "test-hash", duties: "", instructions: "", selected: { skills: ["снятый"], servers: [] },
  };
  let names = ["отчёт-BB"];
  const reads: string[][] = [];
  double.port.roleDetails = async () => {
    reads.push([...names]);
    return { roleId: "r1", currentVersion, selected: currentVersion.selected, versions: [], typicalDuties: [],
      servers: [], serversAvailable: true, missing: ["снятый"],
      skills: names.map(name => ({ name, scope: "bb-user", pluginId: null })) };
  };
  double.port.saveRole = async () => ok("r1", 4);
  const view = await show(double);
  await view.tab("Роли");
  act(() => view.all('[data-part="list"] button')[0]!.click());
  await settle();
  const expand = async (open: boolean) => {
    const details = view.all('[data-part="role-resource-catalog"]')[0] as HTMLDetailsElement;
    act(() => { details.open = open; details.dispatchEvent(new Event("toggle")); });
    await settle();
  };
  await expand(true);
  await view.put("Поиск навыков", "отчёт");
  expect(view.field("отчёт-BB")).toBeTruthy();
  expect(view.text()).toContain("нет в BB");
  expect(view.text()).toContain("Источник: BB");
  expect(view.all("a").find(link => link.textContent === "Открыть навыки BB")?.getAttribute("href"))
    .toBe("/plugins/skill-library/library");
  await expand(false);
  names = ["отчёт-BB", "отчёт-проекта"];
  await expand(true);
  expect(view.field("отчёт-проекта")).toBeTruthy();

  await view.put("Обязанности роли", "Черновик владельца");
  names = ["отчёт-BB", "отчёт-проекта", "отчёт-новый"];
  await view.click("Обновить");
  expect(view.field("отчёт-новый")).toBeTruthy();
  expect(view.field<HTMLTextAreaElement>("Обязанности роли").value).toBe("Черновик владельца");
  expect(reads.at(-1)).toEqual(["отчёт-BB", "отчёт-проекта", "отчёт-новый"]);
});


it("показывает инструменты BB отдельной группой и сохраняет выбранное имя", async () => {
  const double = portDouble();
  const saved: unknown[] = [];
  const selected = { skills: [], servers: [] };
  double.port.roleDetails = async () => ({
    roleId: "r1", currentVersion: {
      roleId: "r1", name: "Исполнитель", department: "mechanicus", permissions: ["task.view"],
      version: 3, hash: "test-hash", duties: "", instructions: "", selected, bridge: ["removed_"],
    },
    selected, versions: [], typicalDuties: [], skills: [], servers: [], serversAvailable: true,
    bridgeTools: [{ name: "sql_query", pluginId: "sql", pluginName: "SQL" }],
  });
  double.port.saveRole = async input => { saved.push(input); return ok("r1", 4); };
  const view = await show(double);
  await view.tab("Роли");
  act(() => view.all('[data-part="list"] button')[0]!.click());
  await settle();
  act(() => { (view.all('[data-part="role-resource-catalog"]')[0] as HTMLDetailsElement).open = true; });
  expect(view.text()).toContain("Инструменты BB");
  expect(view.text()).toContain("нет в BB");
  expect(view.text()).toContain("Выбрано: 1");
  await view.put("Поиск инструментов BB", "SQL");
  await view.toggle("sql_query");
  await view.click("Сохранить роль");
  expect(saved).toEqual([{ roleId: "r1", expectedVersion: 3, duties: "", instructions: "", selected, bridge: ["removed_", "sql_query"] }]);
});


it.each([
  ["toolset_workspace_unavailable", "BB не подготовил рабочую копию"],
  ["toolset_claude_unavailable", "Claude Code недоступен на машине"],
  ["toolset_tracked_settings", "Файл настроек Claude Code отслеживается системой контроля версий"],
  ["toolset_path_conflict", "Путь для настроек или навыка уже занят"],
  ["toolset_settings_invalid", "Локальные настройки Claude Code не удалось прочитать"],
  ["toolset_not_ignored", "Правила исключений не скрывают файлы набора"],
  ["toolset_budget_exhausted", "Истёк общий срок подготовки набора"],
  ["toolset_preparation_failed", "Не удалось подготовить набор на машине"],
])("объясняет запуск с полным набором при %s", async (reason, phrase) => {
  const double = portDouble();
  const selected = { skills: [], servers: [] };
  double.port.roleDetails = async () => ({
    roleId: "r1", currentVersion: {
      roleId: "r1", name: "Исполнитель", department: "mechanicus", permissions: ["task.view"],
      version: 3, hash: "test-hash", duties: "", instructions: "", selected,
    },
    selected, versions: [], typicalDuties: [], skills: [], servers: [], serversAvailable: true,
    latestToolset: { state: "full", missing: [], reason },
  });
  double.port.saveRole = async () => ok("r1", 4);
  const view = await show(double);
  await view.tab("Роли");
  act(() => view.all('[data-part="list"] button')[0]!.click());
  await settle();
  const status = view.all('[data-part="role-toolset-status"]')[0]?.textContent;
  expect(status).toContain("Последняя карточка запущена с полным набором");
  expect(status).toContain(phrase);
});

it.each(["Сохранить поверх", "Взять новую"])("при конфликте сохраняет черновик до явного выбора «%s»", async (label) => {
  const double = portDouble();
  const v1 = { roleId: "r1", name: "Исполнитель", department: "mechanicus", permissions: ["task.view"],
    version: 1, hash: "v1", duties: "", instructions: "", selected: { skills: [], servers: [] } };
  const v2 = { ...v1, version: 2, hash: "v2", instructions: "Текст другого окна" };
  let current = v1;
  double.port.roleDetails = async () => ({ roleId: "r1", skills: [], servers: [], serversAvailable: true,
    selected: current.selected, currentVersion: current, versions: current.version === 1 ? [v1] : [v2, v1], typicalDuties: [] });
  const attempts: unknown[] = [];
  double.port.saveRole = async (input) => {
    attempts.push(input);
    current = v2;
    return input.expectedVersion === 1 ? no("settings_changed") : ok("r1", 3);
  };
  const view = await show(double);
  await view.tab("Роли");
  act(() => view.all('[data-part="list"] button')[0]!.click());
  await settle();
  await view.put("Инструкции роли", "Мой несохранённый текст");
  await view.click("Сохранить роль");
  expect(view.field<HTMLTextAreaElement>("Инструкции роли").value).toBe("Мой несохранённый текст");
  expect(view.all('[data-part="role-conflict"]')[0]?.textContent).toContain("Текст другого окна");
  expect(view.buttons("Сохранить роль")).toHaveLength(0);
  await view.click(label);
  if (label === "Взять новую") {
    expect(attempts).toHaveLength(1);
    expect(view.field<HTMLTextAreaElement>("Инструкции роли").value).toBe("Текст другого окна");
  } else {
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toMatchObject({ expectedVersion: 2, instructions: "Мой несохранённый текст" });
  }
});

it("показывает пару пробы и запускает её только явной кнопкой с хешем показанной формы", async () => {
  const double = portDouble();
  double.now.agents = [agent({ current: { roleId: "r1", model: MODELS[0]!, tools: ["result.report"] } })];
  const starts: unknown[] = [];
  const checks: unknown[] = [];
  double.port.trialOptions = async () => ({ nodeId: "n1", hosts: ["h1"], hostNames: { h1: "Локальный Мак" }, candidates: [
    { hostId: "h1", model: { providerId: "claude-code", modelId: "claude-sonnet-5-6" }, tools: ["result.report"] },
  ] });
  double.port.validateTrial = async (input) => {
    checks.push(input);
    const fingerprint = input.tools.includes("task.transition") ? "changed-settings" : "test-settings";
    return { ok: true, hash: "test-key", fingerprint, warnings: { skills: ["sql"], servers: [] } };
  };
  double.port.startTrial = async (input) => { starts.push(input); return ok("probe", 1); };
  double.port.trial = async () => ({ hash: "test-settings", state: "answered", startedAt: 1, finishedAt: 2,
    projectId: "personal", response: "ПРОБА. Ожидали 4, получили 5. Проверю границу диапазона.", usage: { input: 24, output: 13 } });
  const view = await show(double);
  await openAgent(view);
  await act(() => new Promise((resolve) => setTimeout(resolve, 550)));
  expect(view.text()).toContain("claude-sonnet-5-6 · Локальный Мак");
  expect(checks).toHaveLength(1);
  expect(starts).toHaveLength(0);
  await view.click("Попробовать роль");
  expect(starts).toMatchObject([{ roleId: "r1", hostId: "h1", expectedHash: "test-key", profile: { id: "pf1", rev: 1 } }]);
  await settle();
  expect(view.text()).toContain("Ответ получен");
  await view.toggle("Передача на проверку");
  await act(() => new Promise((resolve) => setTimeout(resolve, 350)));
  expect(view.text()).toContain("Проба устарела");
  expect(view.text()).not.toContain("Ответ получен");
});

it("после выхода из черновика останавливает запущенную пробу в списке ролей", async () => {
  const double = portDouble();
  const requests: unknown[] = [];
  let running = false;
  const probe = { id: "probe", roleId: "r1", state: "running" as const };
  double.port.trialOptions = async () => ({ nodeId: "n1", hosts: ["h1"], candidates: [] });
  double.port.validateTrial = async () => ({ ok: true, hash: "test-key", fingerprint: "test-settings" });
  double.port.startTrial = async (input) => { requests.push(input); running = !("cancelTrialId" in input); return ok("probe", 1); };
  double.port.trial = async () => ({ hash: "test-settings", state: "running", startedAt: 1, projectId: "personal" });
  double.port.activeTrial = async () => running ? probe : null;
  const view = await show(double);
  await openAgent(view);
  await act(() => new Promise((resolve) => setTimeout(resolve, 350)));
  await view.click("Попробовать роль");
  await view.tab("Роли");
  await settle();
  expect(view.text()).toContain("Проба выполняется");
  await view.click("Остановить пробу");
  expect(requests[1]).toEqual({ cancelTrialId: "probe" });
});

it("после успешной карточки показывает причину прежнего полного набора как историю", async () => {
  const double = portDouble();
  const selected = { skills: [], servers: [] };
  double.port.roleDetails = async () => ({
    roleId: "r1", currentVersion: {
      roleId: "r1", name: "Исполнитель", department: "mechanicus", permissions: ["task.view"],
      version: 3, hash: "test-hash", duties: "", instructions: "", selected,
    },
    selected, versions: [], typicalDuties: [], skills: [], servers: [], serversAvailable: true,
    latestToolset: { state: "selected", missing: ["пример"] },
    previousToolsetReason: "toolset_budget_exhausted",
  });
  double.port.saveRole = async () => ok("r1", 4);
  const view = await show(double);
  await view.tab("Роли");
  act(() => view.all('[data-part="list"] button')[0]!.click());
  await settle();
  const status = view.all('[data-part="role-toolset-status"]')[0]?.textContent;
  expect(status).toContain("Причина предыдущего пуска с полным набором · Истёк общий срок подготовки набора");
  expect(status).toContain("В последней карточке отсутствовали: пример");
});
