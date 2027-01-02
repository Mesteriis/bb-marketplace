// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Board } from "../../src/ui/pipeline/board.tsx";
import { Inspector } from "../../src/ui/pipeline/inspector.tsx";
import type { PipelinePort, ProjectCard, Snapshot } from "../../src/ui/pipeline/port.ts";
import { CardUsage, RunUsagePanel } from "../../src/ui/pipeline/usage.tsx";
import { RoleObservationDetails } from "../../src/ui/right-pane/role-observation.tsx";
import { rightT } from "../../src/ui/right-pane/tab-frame.tsx";
import type { AttemptRoleObservation } from "../../src/core/domain/role-observation.ts";
import type { MeasuredAttempt, RunUsage, UsageTotals } from "../../src/core/application/view/pipeline-usage.ts";
import { click, mount, unmountAll } from "./owner-rpc-kit.tsx";

beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); });
afterEach(unmountAll);
const totals: UsageTotals = {
  knownTokens: 6_078_800, newTokens: 200, cacheRead: 5_000, measured: 3, sources: 4, incomplete: true,
  reasons: ["no_measurement"], observedAt: 20_000,
};
const attempts = ["a1", "a2", "v1"].map((id, i): MeasuredAttempt => ({
  attemptId: id, taskId: "c", cardId: "c", kind: "work", round: 1, step: null, stageKey: "dev", roleId: null,
  provider: "codex", model: "model", state: "finished", attemptNo: i + 1, startedAt: 5,
  threadRef: { nodeId: "node", threadId: id }, unusual: false, report: null, lateReports: [],
  reading: { knownTokens: 100, newTokens: 50, cacheRead: 50, cacheWrite: 0, observedAt: 20_000, reasons: [],
    model: null, fallback: null, window: null, measuredTurns: 0, turnCoverageUnknown: true },
}));

const observation: AttemptRoleObservation = {
  delivery: "sent", recommendations: [{ index: 1, kind: "skill", name: "lint" }],
  requested: { providerId: "codex", model: "model" }, observed: null, catalog: null, reported: [], reportedAt: null,
};

it("история заявки перечитывает только раскрытую попытку после сдачи", async () => {
  const roleAttempt = vi.fn<NonNullable<PipelinePort["roleAttempt"]>>()
    .mockResolvedValueOnce({ version: undefined, observation })
    .mockResolvedValueOnce({ version: undefined, observation: { ...observation, reported: [{ index: 1, status: "used" }], reportedAt: 20_000 } });
  const panel = (roleReadKey: number) => <CardUsage total={totals} attempts={attempts} roleAttempt={roleAttempt} roleReadKey={roleReadKey}/>;
  const rendered = mount(panel(1));
  await click(rendered.host.querySelector<HTMLElement>(".ip-usage > summary"));
  expect(roleAttempt.mock.calls).toEqual([]);
  const old = rendered.host.querySelectorAll<HTMLDetailsElement>('[data-part="role-observation"]')[1]!;
  await act(async () => { old.open = true; old.dispatchEvent(new Event("toggle")); });
  expect(roleAttempt.mock.calls).toEqual([["c", "a2"]]);
  expect(old.textContent).toContain("Передано");
  expect(old.textContent).toContain("Не подтверждено");
  rendered.rerender(panel(2));
  await act(async () => {});
  expect(roleAttempt.mock.calls).toEqual([["c", "a2"], ["c", "a2"]]);
  expect(old.open).toBe(true);
  expect(old.textContent).toContain("lint · Использовано");
});

it("общая история стадии раскрывает рекомендации выбранной попытки", async () => {
  const roleAttempt = vi.fn<NonNullable<PipelinePort["roleAttempt"]>>().mockResolvedValue({ version: undefined, observation });
  const usage: RunUsage = { total: totals, attempts: totals, mains: { total: totals, rows: [] },
    stages: [{ key: "dev", label: "Исполнение", ...totals }], cards: [], roles: [], models: [], largest: [] };
  const data = { run: { runId: "run", state: "running", title: "Заявка", now: { kind: "running" }, leftovers: [] },
    stages: [], now: 1, cards: [], usage, attempts } as unknown as Snapshot;
  const panel = mount(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()} roleAttempt={roleAttempt}/>);
  const stage = panel.host.querySelector<HTMLDetailsElement>(".ip-usage-content > div > details")!;
  const row = stage.querySelector<HTMLDetailsElement>('[data-part="role-observation"]')!;
  expect(roleAttempt.mock.calls).toEqual([]);
  await act(async () => { row.open = true; row.dispatchEvent(new Event("toggle")); });
  expect(roleAttempt.mock.calls).toEqual([["c", "a1"]]);
  expect(row.textContent).toContain("В поручении");
  expect(row.textContent).toContain("lint");
});

it("у позднего снимка видны время, происхождение навыка и название сервера словами", () => {
  const shown: AttemptRoleObservation = { ...observation,
    recommendations: [{ kind: "server", index: 1, pluginId: "docs", serverId: "local" }],
    catalog: { at: 27_000, late: true, source: "bb", skills: [{ name: "lint", id: "p1", scope: "bb-project",
      pluginId: null, registrySkillId: null, providers: [], treeHash: null }],
    servers: [{ pluginId: "docs", serverId: "local", state: "ready" }] },
  };
  const panel = mount(<RoleObservationDetails t={rightT} observation={shown}/>);
  expect(panel.host.textContent).toContain("Проектный навык BB");
  expect(panel.host.textContent?.match(/Сервер local плагина docs/g)).toHaveLength(3);
  expect(panel.host.textContent).not.toContain('bb-project');
  expect(panel.host.textContent).not.toContain('["docs","local"]');
  expect(panel.host.textContent).toContain("Снято позже");
  expect(panel.host.querySelector("time")?.dateTime).toBe("1970-01-01T00:00:27.000Z");
});

it("строка карточки свёрнута, все три ссылки сохраняются при отказе BB и после повторного открытия", async () => {
  const open = vi.fn((id: string) => { if (id === "a2") throw new Error("недоступен"); });
  const useThread = (id: string) => ({ waits: false, open: () => open(id) });
  const show = () => mount(<CardUsage total={totals} attempts={attempts} useThread={useThread} />);
  const first = show();
  expect(first.host.querySelector("details")?.open).toBe(false);
  const title = first.host.querySelector("summary")!;
  expect(title.querySelector("strong")?.textContent).toBe("200 новых токенов");
  expect(title.querySelector("small")?.textContent).toBe("5 000 из кэша");
  await click(title);
  expect(first.host.textContent).toContain("6 078 800");
  const buttons = Array.from(first.host.querySelectorAll("button"));
  expect(buttons.map(({ textContent }) => textContent)).toEqual(["Открыть тред", "Открыть тред", "Открыть тред"]);
  await click(buttons[0]);
  await click(buttons[1]);
  expect(first.host.querySelector("[role=alert]")?.textContent).toBe("Не удалось открыть тред");
  expect(first.host.querySelector("details")?.open).toBe(true);
  await click(buttons[2]);
  expect(open.mock.calls).toEqual([["a1"], ["a2"], ["v1"]]);
  first.unmount();
  const next = show();
  await click(next.host.querySelector("summary"));
  expect(next.host.querySelectorAll("button")).toHaveLength(3);
  expect(next.host.textContent).not.toContain("₽");
});

it("расход заявки показывает покрытие и отдельный вклад главного", () => {
  const usage: RunUsage = { total: { ...totals, newTokens: 215 }, attempts: totals,
    mains: { total: { ...totals, newTokens: 15 }, rows: [] }, stages: [], cards: [], roles: [], models: [], largest: [] };
  const rendered = mount(<RunUsagePanel usage={usage} attempts={attempts} stages={[]} cards={[]} />);
  expect(rendered.host.querySelector("details")?.open).toBe(false);
  expect(rendered.host.textContent).toContain("215 новых токенов");
  expect(rendered.host.textContent).toContain("Измерено 3 из 4 попыток");
  expect(rendered.host.textContent).toContain("Главные треды");
  expect(rendered.host.textContent).toContain("15 новых токенов");
});

it("показывает строку на доске и в инспекторе, при новом seq обновляет попытки", async () => {
  const snapshot = {
    run: { runId: "run", state: "running", title: "Заявка", now: { kind: "running" }, leftovers: [] },
    stages: [], now: 1, cards: [{ cardId: "c", no: 1, title: "Карточка", state: "new", rev: 1,
      kind: "work", round: 1, returns: { used: 0, limit: 1 }, after: [], blocks: [], steps: [], threadHistory: ["old"],
      usage: totals, attempts: [attempts[0]] }],
    usage: { total: totals, attempts: totals, mains: { total: totals, rows: [] }, stages: [], roles: [], cards: [], models: [], largest: [] },
    attempts: [attempts[0]],
  } as unknown as Snapshot;
  const board = mount(<Board data={snapshot} busy={false} send={vi.fn()} back={vi.fn()}/>);
  expect(board.host.querySelector(".ip-usage summary")?.textContent).toContain("200 новых токенов");
  await click(board.host.querySelector<HTMLButtonElement>(".ip-card > button"));
  expect(board.host.querySelectorAll(".ip-usage summary")).toHaveLength(2);
  board.unmount();

  const run = vi.fn().mockResolvedValueOnce(snapshot).mockRejectedValueOnce(new Error("связь прервалась")).mockResolvedValueOnce({
    ...snapshot, cards: [{ ...snapshot.cards[0], attempts: attempts.slice(0, 2) }],
  }).mockRejectedValueOnce(new Error("not_found"));
  const port = { run } as unknown as PipelinePort;
  const useThread = (_id: string) => ({ waits: false, open: vi.fn() });
  const item: ProjectCard = { ...snapshot.cards[0]!, runId: "run", runTitle: "Заявка", projectId: "p", projectName: "Проект", runSeq: 1 };
  const inspector = mount(<Inspector item={item} port={port} open={vi.fn()} useThread={useThread}/>);
  await act(async () => {});
  expect(inspector.host.querySelector(".ip-usage summary")?.textContent).toContain("200 новых токенов");
  inspector.rerender(<Inspector item={{ ...item, runSeq: 2 }} port={port} open={vi.fn()} useThread={useThread}/>);
  await act(async () => {});
  expect(inspector.host.querySelector(".ip-usage summary")?.textContent).toContain("последние данные");
  expect(inspector.host.querySelectorAll(".ip-usage button")).toHaveLength(1);
  inspector.rerender(<Inspector item={{ ...item, runSeq: 3 }} port={port} open={vi.fn()} useThread={useThread}/>);
  await act(async () => {});
  expect(inspector.host.querySelector(".ip-usage summary")?.textContent).not.toContain("последние данные");
  expect(inspector.host.querySelectorAll(".ip-usage button")).toHaveLength(2);
  inspector.rerender(<Inspector item={{ ...item, runSeq: 4 }} port={port} open={vi.fn()} useThread={useThread}/>);
  await act(async () => {});
  expect(inspector.host.querySelector(".ip-usage")).toBeNull();
  expect(run.mock.calls).toEqual([["run"], ["run"], ["run"], ["run"]]);
});

it("в сведениях карточки видны причина несостоявшейся сверки и решение архитектора", async () => {
  const item = { cardId: "c", title: "Расчёт", no: 2, state: "accepted", projectName: "Проект", runTitle: "Заявка", runId: "run", round: 2 } as ProjectCard;
  const port = { run: async () => ({ cards: [{ ...item, what: "Проверить расчёт", schemeNotice: "Построитель графа выключен",
    steps: [{ kind: "architecture", round: 1, state: "fail", text: "Перенеси вызов в ядро" }] }] }) } as unknown as PipelinePort;
  const inspector = mount(<Inspector item={item} port={port} open={vi.fn()} />);
  await act(async () => {});
  expect(inspector.host.querySelector('[role="status"]')?.textContent).toBe("Сверка архитектурной схемы не выполнена · Построитель графа выключен");
  expect(inspector.host.querySelector("section b")?.textContent).toBe("Круг 1 · Решение архитектора");
  expect(inspector.host.querySelector("section p")?.textContent).toBe("Перенеси вызов в ядро");
});

it("в сведениях карточки показывает файлы, пропущенные при частичной сверке", async () => {
  const item = { cardId: "c", title: "Расчёт", no: 2, state: "accepted", projectName: "Проект", runTitle: "Заявка", runId: "run", round: 1 } as ProjectCard;
  const port = { run: async () => ({ cards: [{ ...item, steps: [], schemeUnchecked: "Не проверены файлы (1): mixed/new.go" }] }) } as unknown as PipelinePort;
  const inspector = mount(<Inspector item={item} port={port} open={vi.fn()} />);
  await act(async () => {});
  expect(inspector.host.querySelector('[role="status"]')?.textContent).toBe("Не проверены файлы (1): mixed/new.go");
});

it("инспектор перечитывает замечания открытой карточки вместе с её сведениями", async () => {
  const item = { cardId: "c", title: "Расчёт", no: 2, state: "work", projectName: "Проект", runTitle: "Заявка", runId: "run", round: 1, runSeq: 1 } as ProjectCard;
  const reviewFindings = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([
    { no: 4, round: 2, step: 0, place: "sum.ts:4", problem: "Потеря знака", need: "Вернуть знак", state: "open", note: null },
  ]);
  const port = { run: async () => ({ cards: [{ ...item, steps: [] }] }), reviewFindings } as unknown as PipelinePort;
  const inspector = mount(<Inspector item={item} port={port} open={vi.fn()} />);
  await act(async () => {});
  expect(reviewFindings.mock.calls).toEqual([["run", "c"]]);
  expect(inspector.host.querySelector('[aria-label="Замечания ревью"]')).toBeNull();
  inspector.rerender(<Inspector item={{ ...item, runSeq: 2 }} port={port} open={vi.fn()} />);
  await act(async () => {});
  expect(reviewFindings.mock.calls).toEqual([["run", "c"], ["run", "c"]]);
  expect(inspector.host.querySelector('[aria-label="Замечания ревью"] code')?.textContent).toBe("sum.ts:4");
});


it("расход карточки закрывает модальное окно до открытия треда, управление доступно без замера", async () => {
  const snapshot = {
    run: { runId: "run", state: "running", title: "Заявка", now: { kind: "running" }, leftovers: [] },
    stages: [], now: 1, cards: [{ cardId: "c", no: 1, title: "Карточка", state: "new", rev: 1,
      kind: "work", round: 1, returns: { used: 0, limit: 1 }, after: [], blocks: [], steps: [], threadHistory: ["old"],
      usage: null, attempts: [attempts[0]] }],
    usage: null, attempts: [attempts[0]],
  } as unknown as Snapshot;
  const launched = vi.fn((_id: string) => document.querySelectorAll('[role="dialog"]').length);
  const useThread = (id: string) => ({ waits: false, open: () => launched(id) });
  const board = mount(<Board data={snapshot} busy={false} send={vi.fn()} back={vi.fn()} useThread={useThread}/>);
  await click(board.host.querySelector<HTMLButtonElement>(".ip-card > button"));
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  await click(document.querySelector<HTMLElement>('[role="dialog"] .ip-usage summary'));
  await click(document.querySelector<HTMLButtonElement>('[role="dialog"] .ip-usage button'));
  expect(launched.mock.results).toEqual([{ type: "return", value: 0 }]);
  expect(launched.mock.calls).toEqual([["a1"]]);
  expect(board.host.textContent).toContain("Нет данных о расходе");
});
