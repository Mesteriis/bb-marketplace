// К8 (T1575, «Бэклог»): идея, записанная агентом из чата. Настоящие база и хранилище конвейера; агент только кладёт в
// бэклог — контракт заявки принимает владелец, отдавая её в работу.
import { afterEach, describe, expect, it } from "vitest";
import { contractTransitions } from "../src/composition/planning.ts";
import { addChatIdea, type ChatIdeaInput } from "../src/core/application/chat-idea.ts";
import { readCardsView } from "../src/core/application/view/pipeline-board.ts";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { pipelineRunsPort } from "../src/core/orchestration/pipeline/run-port.ts";
import { readRun, saveVersion } from "../src/core/orchestration/pipeline/store.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createUnitOfWork, type Tx } from "../src/core/storage/unit-of-work.ts";
import { createTestStorage } from "./support/sqlite-port.ts";

const open: ReturnType<typeof createTestStorage>[] = [];
afterEach(() => { for (const st of open.splice(0)) st.close(); });
const HOUR = 3_600_000;

function world({ pipeline = true }: { pipeline?: boolean } = {}) {
  const st = createTestStorage();
  open.push(st);
  if (!runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok) throw new Error("migrations");
  const uow = createUnitOfWork(st.port, () => null);
  const write = <T>(work: (tx: Tx) => T): T => {
    const done = uow.run(work);
    if (!done.ok) throw new Error(done.error.code);
    return done.value as T;
  };
  write((tx) => {
    tx.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1', 'Сайт', 1, 1, 'seed')");
    tx.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p2', 'Бот', 1, 1, 'seed')");
    tx.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p3', 'Без репозитория', 1, 1, 'seed')");
    for (const [id, project, bb] of [["b1", "p1", "bb-site"], ["b2", "p2", "bb-bot"]]) {
      tx.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES (?, ?, 'n1', ?, 'active', 1, 1, 'seed')", [id!, project!, bb!]);
    }
    if (!pipeline) return;
    const { id, name, definition } = developmentPipeline((family) => ({ provider_id: "claude-code", model_id: `claude-${family}-5-6` }));
    if (!saveVersion(tx, { id, name, definition, base_version: 0 }, { actor: "seed", now: 1 }).ok) throw new Error("pipeline");
  });
  let ids = 0;
  const deps = { nodeId: "n1", runs: pipelineRunsPort, contract: contractTransitions, newId: () => `id-${++ids}` };
  const add = (input: Partial<ChatIdeaInput> = {}) => write((tx) => addChatIdea(tx, deps, {
    title: "Тёмная тема", text: "Сделать тёмную тему", bbProjectId: "bb-site", threadId: "thr_1", now: 10_000, ...input,
  }));
  const ideas = () => uow.read((reader) => readCardsView(reader, {}, () => true, { now: 10_000 })).ideas;
  return { st, add, ideas, write };
}

describe("идея из чата", () => {
  it("ложится в бэклог проекта треда с меткой чата и тредом; контракт заявки не принят", () => {
    const w = world();
    const found = w.add();
    expect(found).toEqual({ ok: true, runId: "id-1", projectName: "Сайт", existing: false });
    expect(w.ideas()).toEqual([{
      runId: "id-1", rev: readRun(w.st.port, "id-1")!.rev, title: "Тёмная тема", text: "Сделать тёмную тему", projectId: "p1", projectName: "Сайт",
      pipelineId: "development", pipelineName: "Разработка", createdAt: 10_000, source: "chat", thread: { nodeId: "n1", threadId: "thr_1" },
    }]);
    expect(readRun(w.st.port, "id-1")).toMatchObject({ state: "backlog", branch: "imperium/id-1", started_at: null });
    expect(w.st.port.get("SELECT contract_rev_id, state, created_by FROM campaign WHERE id = 'id-1'"))
      .toEqual({ contract_rev_id: null, state: "active", created_by: "thread:n1:thr_1" });
  });

  it("черновик контракта и требование записаны на агента с тредом-источником, события — его же", () => {
    const w = world();
    w.add();
    expect(w.st.port.get("SELECT status, purpose, created_by FROM product_contract_revision WHERE campaign_id = 'id-1'"))
      .toEqual({ status: "draft", purpose: "Сделать тёмную тему", created_by: "thread:n1:thr_1" });
    expect(w.st.port.all("SELECT code, text, created_by FROM requirement")).toEqual([{ code: "R-1", text: "Сделать тёмную тему", created_by: "thread:n1:thr_1" }]);
    const events = w.st.port.all<{ action: string; actor_json: string }>("SELECT action, actor_json FROM event ORDER BY seq");
    expect(events.map((event) => [event.action, JSON.parse(event.actor_json)])).toEqual([
      ["contract.drafted", { kind: "agent", id: "thread:n1:thr_1" }], ["requirement.added", { kind: "agent", id: "thread:n1:thr_1" }],
    ]);
  });

  it.each([
    ["тот же вызов", {}],
    ["пробелы, переносы и регистр другие", { text: "  сделать  ТЁМНУЮ\nтему " }],
    ["другое название при том же тексте", { title: "Ночь" }],
  ])("повтор (%s) — прежняя идея, записей и траты часа нет", (_name, again) => {
    const w = world();
    w.add();
    expect(w.add(again)).toEqual({ ok: true, runId: "id-1", projectName: "Сайт", existing: true });
    expect(w.ideas()).toHaveLength(1);
    // Двадцать повторов не тратят часовой предел.
    for (let n = 0; n < 25; n++) w.add(again);
    expect(w.add({ text: "Другая мысль" })).toMatchObject({ ok: true, existing: false });
  });

  it.each([
    ["другой тред", { threadId: "thr_2" }],
    ["другой текст", { text: "Сделать светлую тему" }],
  ])("не повтор: %s — новая идея", (_name, other) => {
    const w = world();
    w.add();
    expect(w.add(other)).toMatchObject({ ok: true, existing: false });
    expect(w.ideas()).toHaveLength(2);
  });

  it("тот же текст для другого проекта — новая идея; повтор узнаётся внутри своего", () => {
    const w = world();
    const to = (project: string) => w.add({ bbProjectId: "bb-other", project });
    expect(to("Сайт")).toMatchObject({ ok: true, projectName: "Сайт", existing: false, runId: "id-1" });
    const second = to("Бот");
    expect(second).toMatchObject({ ok: true, projectName: "Бот", existing: false });
    expect(w.ideas().map((idea) => idea.projectId).sort()).toEqual(["p1", "p2"]);
    expect(to("Бот")).toEqual({ ...second, existing: true });
    expect(to("Сайт")).toMatchObject({ existing: true, runId: "id-1" });
  });

  it("идею, ушедшую из бэклога, тот же текст записывает заново", () => {
    const w = world();
    w.add();
    w.write((tx) => void tx.run("UPDATE pipeline_run SET state = 'stopped'"));
    expect(w.add()).toMatchObject({ ok: true, existing: false });
  });

  it.each(["Бот", "бот", "p2"])("из треда без своего проекта идея идёт в названный (%s)", (project) => {
    const w = world();
    expect(w.add({ project, bbProjectId: "bb-other" })).toMatchObject({ ok: true, projectName: "Бот" });
    expect(w.ideas()[0]!.projectId).toBe("p2");
  });

  it.each(["Сайт", "сайт", "p1"])("тред со своим проектом может назвать только его (%s)", (project) => {
    expect(world().add({ project })).toMatchObject({ ok: true, projectName: "Сайт" });
  });

  it.each([
    ["тред непривязанного проекта", { bbProjectId: "bb-other" }, "project_unlinked"],
    ["чужой проект из треда со своим", { project: "Бот" }, "project_foreign"],
    ["незнакомое имя из треда со своим проектом", { project: "Склад" }, "project_foreign"],
    ["незнакомое имя", { project: "Склад", bbProjectId: "bb-other" }, "project_unknown"],
    ["проект без действующей привязки", { project: "Без репозитория", bbProjectId: "bb-other" }, "project_unlinked"],
    ["пустое название", { title: "  " }, "title_invalid"],
    ["название длиннее 200 знаков", { title: "я".repeat(201) }, "title_invalid"],
    ["пустой текст", { text: "" }, "text_invalid"],
    ["текст длиннее 16 000 знаков", { text: "я".repeat(16_001) }, "text_invalid"],
  ] as const)("отказ: %s — записей нет", (_name, input, reason) => {
    const w = world();
    expect(w.add(input)).toEqual({ ok: false, reason });
    expect([w.ideas(), w.st.port.all("SELECT id FROM campaign")]).toEqual([[], []]);
  });

  it("предел размера — включительно", () => {
    const w = world();
    expect(w.add({ title: "я".repeat(200), text: "я".repeat(16_000) })).toMatchObject({ ok: true });
  });

  it("двадцать идей в час на проект; убранные тоже считаются, соседний проект не задет", () => {
    const w = world();
    for (let n = 0; n < 20; n++) expect(w.add({ now: 10_000 + n, text: `Идея ${n}` })).toMatchObject({ ok: true });
    w.write((tx) => void tx.run("UPDATE pipeline_run SET state = 'stopped'"));
    expect(w.add({ now: 20_000 })).toEqual({ ok: false, reason: "limit" });
    expect(w.add({ now: 20_000, bbProjectId: "bb-bot", text: "Для бота" })).toMatchObject({ ok: true, projectName: "Бот" });
    // Час от первой идеи прошёл: освободилось одно место.
    expect(w.add({ now: 9_999 + HOUR })).toEqual({ ok: false, reason: "limit" });
    expect(w.add({ now: 10_000 + HOUR })).toMatchObject({ ok: true });
  });

  it("без живого конвейера идею положить некуда", () => {
    expect(world({ pipeline: false }).add()).toEqual({ ok: false, reason: "no_pipeline" });
  });
});
