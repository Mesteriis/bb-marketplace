// @vitest-environment jsdom
// P5-09, проверка 7: форма кампании на двойнике порта. Успех — только после ответа сервера.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { isUuidV7 } from "../../src/core/domain/index.ts";
import { UI_CAMPAIGNS_KEYS } from "../../src/core/i18n/keys/ui-campaigns.ts";
import { CampaignForm, type CampaignFormPort, type CampaignInput } from "../../src/ui/campaigns/campaign-form.tsx";
import { UI_CAMPAIGNS_RU } from "../../src/ui/i18n/ru/ui-campaigns.ts";
import { NotSent } from "../../src/ui/not-sent.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Answer = Awaited<ReturnType<CampaignFormPort["create"]>>;

const UNCONFIRMED = "Создание не подтверждено. Повторная отправка тех же значений не создаст вторую кампанию";
const roots: { root: Root; host: HTMLElement }[] = [];
afterEach(() => {
  for (const { root, host } of roots.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
});
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

function mount(create: CampaignFormPort["create"]) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  const port = { create };
  const render = (projectId: string) => act(() => root.render(<CampaignForm projectId={projectId} port={port} />));
  render("p1");
  const field = (name: string) => host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)!;
  const type = (name: string, value: string) => {
    const element = field(name);
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    act(() => {
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const button = () => host.querySelector("button")!;
  const submit = async () => {
    act(() => { button().click(); });
    await settle();
  };
  const alert = () => host.querySelector('[role="alert"]')?.textContent;
  const values = () => Object.keys(VALUES).map((name) => field(name).value);
  return { host, field, type, button, submit, render, alert, values, text: () => host.textContent ?? "" };
}

const VALUES: Readonly<Record<string, string>> = {
  title: "Пульт", goal: "Первый проход", purpose: "Проверить сквозной путь", scenarios: "Владелец запускает одну задачу\n\n Вторая ",
  configurations: "", delivery: "Файл в выделенном проекте", authority: "Владелец", exclusions: "", acceptance: "Задача принята владельцем",
  code: "R01", text: "Файл отчёта создан", basis: "Старт среза S1",
};
const fill = (form: ReturnType<typeof mount>) => Object.entries(VALUES).forEach(([name, value]) => form.type(name, value));

describe("форма кампании", () => {
  it("отдаёт порту все поля: списки по строкам, пустые строки отброшены", async () => {
    const sent: CampaignInput[] = [];
    const form = mount(async (input) => { sent.push(input); return { ok: true, campaignId: "c1" }; });
    fill(form);
    await form.submit();
    expect(sent).toStrictEqual([{
      projectId: "p1", title: "Пульт", goal: "Первый проход", basis: "Старт среза S1",
      contract: {
        purpose: "Проверить сквозной путь", scenarios: ["Владелец запускает одну задачу", "Вторая"], configurations: [],
        delivery: "Файл в выделенном проекте", authority: "Владелец", exclusions: [], acceptance: ["Задача принята владельцем"],
      },
      requirement: { code: "R01", text: "Файл отчёта создан" },
    }]);
  });

  it("успех не показан до ответа; кнопка недоступна; второе нажатие вызова не даёт", async () => {
    let calls = 0;
    let answer: (value: Answer) => void = () => undefined;
    const form = mount(() => { calls += 1; return new Promise<Answer>((resolve) => { answer = resolve; }); });
    fill(form);
    await form.submit();
    expect([calls, form.button().disabled, form.text().includes("Кампания создана")]).toEqual([1, true, false]);
    await form.submit();
    act(() => { form.host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(calls).toBe(1);
    await act(async () => answer({ ok: true, campaignId: "c1" }));
    expect([form.button().disabled, form.text().includes("Кампания создана")]).toEqual([true, true]);
  });

  it.each<[string, string]>([
    ["project_not_bound", "У проекта нет действующей привязки на этом узле: сначала привяжите проект"],
    ["нет_такого_кода", "Кампания не создана: отказ нет_такого_кода"],
  ])("отказ %s — текст у формы, введённое сохраняется", async (code, message) => {
    const form = mount(async () => ({ ok: false, code, status: "rejected", retryable: false }));
    fill(form);
    await form.submit();
    expect(form.host.querySelector('[role="alert"]')?.textContent).toBe(message);
    expect([form.field("title").value, form.field("basis").value, form.button().disabled]).toEqual(["Пульт", "Старт среза S1", false]);
    expect(form.text()).not.toContain("Кампания создана");
  });

  it("сбой порта — сообщение без успеха, повторить можно", async () => {
    const form = mount(() => Promise.reject(new Error("ECONNRESET")));
    fill(form);
    await form.submit();
    expect(form.alert()).toBe(UNCONFIRMED);
    expect([form.field("goal").value, form.button().disabled, form.text().includes("ECONNRESET")]).toEqual(["Первый проход", false, false]);
  });

  it("после успеха поля очищены, повторная отправка закрыта", async () => {
    let calls = 0;
    const form = mount(async () => { calls += 1; return { ok: true, campaignId: "c1" }; });
    fill(form);
    await form.submit();
    expect(form.values()).toEqual(Array.from({ length: 12 }, () => ""));
    await form.submit();
    act(() => { form.host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await settle();
    expect([calls, form.button().disabled, form.field("title").readOnly, form.text().includes("Кампания создана")]).toEqual([1, true, true, true]);
  });

  it("идентификатор команды — UUIDv7 на набор значений: повтор тот же, изменённое поле или проект — новый", async () => {
    const ids: string[] = [];
    const form = mount((_input, commandId) => { ids.push(commandId); return Promise.reject(new Error("lost")); });
    fill(form);
    await form.submit();
    await form.submit();
    form.type("title", "Другой");
    await form.submit();
    form.type("title", "Пульт");
    await form.submit();
    form.render("p2");
    await form.submit();
    const [first, again, changed, back, other] = ids;
    expect(ids.map(isUuidV7)).toEqual([true, true, true, true, true]);
    expect([again, back]).toEqual([first, first]);
    expect(new Set([first, changed, other]).size).toBe(3);
  });

  const refused = (code: string, status: string, retryable: boolean) => ({ ok: false, code, status, retryable }) as unknown as Answer;
  it.each<[string, string, boolean, number]>([
    ["project_not_bound", "rejected", false, 2], ["command_id_reused", "rejected", false, 1], ["storage_busy", "rejected", true, 1], ["not_ready", "rejected", true, 1],
    ["snapshot_unavailable", "rejected", true, 1], ["internal_error", "rejected", true, 1], ["rev_conflict", "conflict", true, 1], ["transaction_aborted", "unknown", true, 1],
    ["stored_outcome_malformed", "unknown", false, 1],
  ])("после отказа %s (%s, retryable %s) повтор тех же значений: разных идентификаторов %i", async (code, status, retryable, distinct) => {
    const ids: string[] = [];
    const form = mount(async (_input, commandId) => { ids.push(commandId); return refused(code, status, retryable); });
    fill(form);
    await form.submit();
    await form.submit();
    expect([ids.length, new Set(ids).size]).toEqual([2, distinct]);
  });

  it.each<[string, string, boolean]>([["transaction_aborted", "unknown", true], ["command_id_reused", "rejected", false]])(
    "%s — «не подтверждено», а не отказ: команда могла исполниться", async (code, status, retryable) => {
      const form = mount(async () => refused(code, status, retryable));
      fill(form);
      await form.submit();
      expect(form.alert()).toBe(UNCONFIRMED);
    });

  it("временный отказ показан своим текстом, ввод цел", async () => {
    const form = mount(async () => refused("storage_busy", "rejected", true));
    fill(form);
    const typed = form.values();
    await form.submit();
    expect([form.alert() !== UNCONFIRMED, form.alert()!.length > 0, form.button().disabled]).toEqual([true, true, false]);
    expect(form.values()).toEqual(typed);
  });

  it.each<[string, () => unknown]>([
    ["синхронный бросок", () => { throw new Error("boom"); }],
    ["undefined", () => Promise.resolve(undefined)],
    ["null", () => Promise.resolve(null)],
    ["не промис", () => 7],
    ["{ok:false} без кода", () => Promise.resolve({ ok: false })],
    ["код не строка", () => Promise.resolve({ ok: false, code: 5 })],
    ["пустой код", () => Promise.resolve({ ok: false, code: "", status: "rejected", retryable: false })],
    ["без status", () => Promise.resolve({ ok: false, code: "project_not_bound", retryable: false })],
    ["без retryable", () => Promise.resolve({ ok: false, code: "project_not_bound", status: "rejected" })],
    ["чужой status", () => Promise.resolve({ ok: false, code: "project_not_bound", status: "ok", retryable: false })],
    ["ok: 1", () => Promise.resolve({ ok: 1, campaignId: "c1" })],
    ["успех без идентификатора", () => Promise.resolve({ ok: true })],
    ["пустой идентификатор", () => Promise.resolve({ ok: true, campaignId: "" })],
  ])("%s — «не подтверждено», ввод цел, повтор с тем же идентификатором", async (_name, broken) => {
    const ids: string[] = [];
    const form = mount(((_input: CampaignInput, commandId: string) => { ids.push(commandId); return broken(); }) as CampaignFormPort["create"]);
    fill(form);
    const typed = form.values();
    await form.submit();
    expect([form.alert(), form.button().disabled, form.field("title").readOnly, form.text().includes("Кампания создана")]).toEqual([UNCONFIRMED, false, false, false]);
    expect(form.values()).toEqual(typed);
    await form.submit();
    expect([ids.length, new Set(ids).size]).toEqual([2, 1]);
  });

  it("у каждого ключа области есть русская строка с префиксом campaigns.", () => {
    expect(Object.keys(UI_CAMPAIGNS_RU)).toEqual([...UI_CAMPAIGNS_KEYS]);
    for (const key of UI_CAMPAIGNS_KEYS) expect([key.startsWith("campaigns."), UI_CAMPAIGNS_RU[key].trim().length > 0]).toEqual([true, true]);
  });
});

describe("команда не уходила (D914)", () => {
  it("отмена фразы: ни отказа, ни «не подтверждено», значения на месте, повтор с тем же id", async () => {
    const ids: string[] = [];
    const form = mount(async (_input, commandId) => {
      ids.push(commandId);
      throw new NotSent("cancelled");
    });
    for (const [name, value] of Object.entries(VALUES)) form.type(name, value);
    await form.submit();
    expect([form.alert(), form.button().disabled, form.field("title").value]).toEqual([undefined, false, "Пульт"]);
    await form.submit();
    expect(ids[1]).toBe(ids[0]);
  });
});
