// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { Board } from "../../src/ui/pipeline/board.tsx";
import type { Snapshot } from "../../src/ui/pipeline/port.ts";
import { click, mount, unmountAll } from "./owner-rpc-kit.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(unmountAll);

it("показывает варианты с последствиями и отправляет все ответы одной командой", async () => {
  const head = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const send = vi.fn(async () => true);
  const scope = {
    affectedR: ["R1"], recommendation: "mine", why: "не раскрываем старые документы",
    alternatives: [
      { id: "mine", label: "Вижу только я", consequence: "Архив остаётся личным", patch: [] },
      { id: "team", label: "Видит вся команда", consequence: "Команда видит старые документы", patch: [] },
    ],
  };
  const data = {
    run: { runId: "run", state: "running", title: "Общий архив", now: { kind: "working" }, waiting: null },
    cards: [], stages: [],
    productQuestion: { id: "q", rev: 1, head, groups: [
      { ...scope, reasonKind: "access" },
      { affectedR: ["R5"], reasonKind: "cost", recommendation: "free", why: "затраты сохраняются",
        alternatives: [
          { id: "free", label: "Свой архив", consequence: "Нет оплаты", patch: [] },
          { id: "rent", label: "Аренда", consequence: "Плата каждый месяц", patch: [] },
        ] },
    ] },
  } as unknown as Snapshot;
  const { host } = mount(<Board data={data} busy={false} send={send} back={() => {}} />);
  const form = host.querySelector("form[aria-label='Существенный выбор']")!;
  expect(form.textContent).toContain("не раскрываем старые документы");
  expect(form.textContent).toContain("Команда видит старые документы");
  expect(form.querySelectorAll("fieldset")).toHaveLength(2);
  const [mine, team, free] = Array.from(form.querySelectorAll<HTMLInputElement>("input[type=radio]"));
  const submit = form.querySelector<HTMLButtonElement>("button")!;
  expect(mine?.checked).toBe(false);
  expect(submit.disabled).toBe(true);
  await click(team);
  expect(submit.disabled).toBe(true);
  await click(free);
  await click(submit);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    name: "question.answer", scope: { campaign: "run" }, expectedRev: 1,
    payload: { question_id: "q", shown_head: head, selections: ["team", "free"] },
  });
});

it("показывает точный состав требований и допущение до подтверждения", () => {
  const data = {
    run: { runId: "run", state: "running", title: "Архив", now: { kind: "working" }, waiting: null },
    cards: [], stages: [],
    productQuestion: { id: "q", rev: 1, head: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      assumptions: ["Сохранил порядок полей"],
      baseline: [{ id: "R1", title: "Общий архив", check: "Открыть архив", expected: "Виден всем" },
        { id: "R3", title: "Публичный поиск", check: null, expected: null }],
      groups: [{ reasonKind: "access", affectedR: ["R1", "R2", "R3"], recommendation: "mine", why: "Архив личный",
        alternatives: [{ id: "mine", label: "Вижу только я", consequence: "Личный доступ", patch: [
          { id: "R1", title: "Личный архив", check: "Войти как коллега", expected: "Архив не виден" },
          { id: "R2", title: "Подсказка", check: "Открыть справку", expected: "Есть правила доступа" },
          { id: "R3", kind: "remove" },
        ] }],
      }],
    },
  } as unknown as Snapshot;
  const { host } = mount(<Board data={data} busy={false} send={vi.fn()} back={() => {}} />);
  expect(host.textContent).toContain("Сохранил порядок полей");
  expect(host.textContent).toContain("Изменится R1");
  expect(host.textContent).toContain("Общий архив");
  expect(host.textContent).toContain("Войти как коллега");
  expect(host.textContent).toContain("Архив не виден");
  expect(host.textContent).toContain("Добавится R2");
  expect(host.textContent).toContain("Есть правила доступа");
  expect(host.textContent).toContain("Уйдёт R3");
  expect(host.textContent).toContain("Публичный поиск");
});
