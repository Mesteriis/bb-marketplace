// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import type { PipelineChange } from "../../src/core/domain/pipeline-change.ts";
import { Board } from "../../src/ui/pipeline/board.tsx";
import type { Snapshot } from "../../src/ui/pipeline/port.ts";
import { click, mount, unmountAll } from "./owner-rpc-kit.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(unmountAll);

it("на доске видны история изменений и сбой чтения главного", async () => {
  const change: PipelineChange = {
    id: "c1", runId: "r", commandId: "c1", kind: "proposal", state: "received", rev: 1, createdAt: 2, updatedAt: 2,
    decisionId: null, appliedContractRevisionId: null,
    impact: { v: 1, classification: "proposal", text: "Добавь Android\nИ офлайн", sourceTs: 2,
      source: { kind: "thread", nodeId: "local", threadId: "main", requestId: "rq", seq: 1 },
      basis: { contractRevisionId: "contract", plan: null, requirements: null } },
  };
  const data = {
    run: { runId: "r", state: "paused", now: { kind: "paused" }, waiting: null },
    cards: [], stages: [], changes: [change],
    changeIntakeIssue: { code: "thread_history_unavailable", threadId: "old" },
  } as unknown as Snapshot;
  const open = vi.fn();
  const send = vi.fn();
  const { host } = mount(<Board data={data} busy={false} send={send} back={vi.fn()} useThread={(id) => ({ waits: false, open: () => open(id) })} />);
  const journal = host.querySelector("section[aria-label='Изменения заявки']")!;
  expect(journal.querySelector("[role='status']")?.textContent).toBe("Не удалось дочитать сообщения главного треда.");
  const item = journal.querySelector("li")!;
  expect(item.querySelector("summary")?.textContent).toBe("Предложенное изменение · Получено");
  expect(item.querySelector("p")?.textContent).toBe("Добавь Android\nИ офлайн");
  await click(item.querySelector("button")!);
  expect(open).toHaveBeenCalledExactlyOnceWith("main");
  expect(send).not.toHaveBeenCalled();
});

it("показывает группы, обе пары сроков и отсутствие срока в том же журнале", () => {
  const unknown: PipelineChange = { id: "c1", runId: "r", commandId: "c1", kind: "proposal", state: "awaiting_decision",
    rev: 2, createdAt: 1, updatedAt: 2, decisionId: null, appliedContractRevisionId: null,
    impact: { v: 1, text: "Добавь Android", source: { kind: "panel", actorId: "owner" }, sourceTs: 1,
      classification: "proposal", basis: { contractRevisionId: null, requirements: null, plan: null },
      proposal: { v: 1, kind: "requirements", changes: [], scenarios: [], forecast: { status: "unknown", reason: "no_plan" } } },
  };
  const time = (remainingMs: number) => ({ status: "value", remainingMs });
  const result = (remainingMs: number) => ({ p50: time(remainingMs), p90: time(remainingMs), blockers: [], gaps: [] });
  const known: PipelineChange = { ...unknown, id: "c2", impact: { ...unknown.impact, proposal: {
    v: 1, kind: "plan", changes: [], scenarios: [], interfaces: [],
    positions: [{ key: "android", group: "add", effect: "add", reason: "Проверка Android" }],
    forecast: { status: "compared", before: result(120000), after: result(180000), delta: { p50: 60000, p90: 60000 } },
  } } };
  const data = { run: { runId: "r", state: "running" }, cards: [], stages: [], changes: [unknown, known], now: 1000 } as unknown as Snapshot;
  const { host } = mount(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()}/>);
  const journal = host.querySelector("section[aria-label='Изменения заявки']")!;
  expect(journal.textContent).toContain("Срок пока неизвестен");
  expect(journal.textContent).toContain("Добавим · 1");
  expect(journal.textContent).toContain("Сейчас · 2 мин / 2 мин");
  expect(journal.textContent).toContain("Если применить сейчас · 3 мин / 3 мин");
  expect(journal.textContent).toContain("Разница · +1 мин / +1 мин");
});

it("открывает форму изменения заявки в работе", async () => {
  const data = { run: { runId: "r", state: "running" }, cards: [], stages: [] } as unknown as Snapshot;
  const { host } = mount(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()} />);
  const button = Array.from(host.querySelectorAll("button")).find(node => node.textContent === "Изменить заявку");
  expect(button).toBeDefined();
  await click(button);
  expect(host.querySelector("textarea[aria-label='Что изменить в заявке']")?.textContent).toBe("");
});

it("после двух пересчётов показывает причину и повтор без ввода текста", async () => {
  const change: PipelineChange = { id: "c1", runId: "r", commandId: "c1", kind: "proposal", state: "awaiting_decision",
    rev: 8, createdAt: 1, updatedAt: 8, decisionId: null, appliedContractRevisionId: null,
    impact: { v: 1, text: "Убери прежний поиск", source: { kind: "panel", actorId: "owner" }, sourceTs: 1,
      classification: "proposal", basis: { contractRevisionId: null, requirements: null, plan: null },
      reanalysis: { count: 2, reason: "compensation_required old-search" }, failure: { code: "change_reanalysis_exhausted", retryable: false } },
  };
  const data = { run: { runId: "r", state: "running" }, cards: [], stages: [], changes: [change] } as unknown as Snapshot;
  const send = vi.fn();
  const { host } = mount(<Board data={data} busy={false} send={send} back={vi.fn()} />);
  expect(host.querySelector("li [role='status']")?.textContent).toContain("Работа (old-search) уже вошла в ветку заявки. Нужно отдельное исправление.");
  await click(Array.from(host.querySelectorAll("button")).find(node => node.textContent === "Рассмотреть заново"));
  expect(send).toHaveBeenCalledExactlyOnceWith({ name: "change.analyze", scope: { campaign: "r" }, expectedRev: 8, payload: { id: "c1" } });
});

it("после отказов создания задачи показывает причину и действие «Рассмотреть заново»", async () => {
  const change: PipelineChange = { id: "c1", runId: "r", commandId: "c1", kind: "proposal", state: "clarifying",
    rev: 4, createdAt: 1, updatedAt: 4, decisionId: null, appliedContractRevisionId: null,
    impact: { v: 1, text: "Добавь Android", source: { kind: "panel", actorId: "owner" }, sourceTs: 1,
      classification: "proposal", basis: { contractRevisionId: null, requirements: null, plan: null },
      creation: { attempts: 3, after: null }, failure: { code: "host_unavailable", retryable: true } } };
  const data = { run: { runId: "r", state: "running" }, cards: [], stages: [], changes: [change] } as unknown as Snapshot;
  const send = vi.fn();
  const { host } = mount(<Board data={data} busy={false} send={send} back={vi.fn()} />);
  expect(host.querySelector("li [role='status']")?.textContent).toBe("Не удалось создать задачу разбора · host_unavailable");
  await click(Array.from(host.querySelectorAll("button")).find(node => node.textContent === "Рассмотреть заново"));
  expect(send).toHaveBeenCalledExactlyOnceWith({ name: "change.analyze", scope: { campaign: "r" }, expectedRev: 4, payload: { id: "c1" } });
});

it("после отказа проверки видна причина и можно разобрать те же слова заново", async () => {
  const change: PipelineChange = { id: "c1", runId: "r", commandId: "c1", kind: "proposal", state: "clarifying",
    rev: 4, createdAt: 1, updatedAt: 4, decisionId: null, appliedContractRevisionId: null,
    impact: { v: 1, text: "Добавь Android", source: { kind: "panel", actorId: "owner" }, sourceTs: 1,
      classification: "proposal", basis: { contractRevisionId: null, requirements: null, plan: null },
      failure: { code: "meaningful_checks_required R1", retryable: true } } };
  const data = { run: { runId: "r", state: "running" }, cards: [], stages: [], changes: [change] } as unknown as Snapshot;
  const send = vi.fn();
  const { host } = mount(<Board data={data} busy={false} send={send} back={vi.fn()} />);
  expect(host.querySelector("li [role='status']")?.textContent).toBe("Разбор прервался · meaningful_checks_required R1");
  await click(Array.from(host.querySelectorAll("button")).find(node => node.textContent === "Рассмотреть заново"));
  expect(send).toHaveBeenCalledExactlyOnceWith({ name: "change.analyze", scope: { campaign: "r" }, expectedRev: 4, payload: { id: "c1" } });
});

it("у повреждённой заявки видно редакцию и доступна остановка", () => {
  const data = { run: { runId: "r", state: "waiting_owner", now: { kind: "waiting_owner" },
    note: "Изменение заявки повреждено · редакция 2 (broken)", waiting: { reason: "change_damaged", cardId: null,
      actions: ["stop"], since: 20, params: { id: "broken", revision: 2 } } }, stages: [], cards: [] } as unknown as Snapshot;
  const { host } = mount(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()} />);
  expect(host.textContent).toContain("Изменение заявки повреждено · редакция 2 (broken)");
  expect(Array.from(host.querySelectorAll("button")).map(node => node.textContent)).toContain("Остановить");
  expect(host.textContent).not.toContain("Изменить заявку");
});

it.each([["existing-project", false], ["development", true]] as const)("«Изменить заявку» у конвейера %s — %s", (pipelineId, shown) => {
  const data = { run: { runId: "r", pipelineId, state: "running" }, cards: [], stages: [] } as unknown as Snapshot;
  const { host } = mount(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()} />);
  expect((host.textContent ?? "").includes("Изменить заявку")).toBe(shown);
});
