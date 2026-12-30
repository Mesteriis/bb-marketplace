// К8 (T1575, «Бэклог»): инструмент агента `imperium_idea_add` в собранном плагине — кому выдан, что пишет и кому
// отказывает словами.
import { afterEach, describe, expect, it } from "vitest";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { saveVersion } from "../src/core/orchestration/pipeline/store.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { meta, owned, seedExecutor, sql, unloadAll } from "./support/adapter-bb-kit.ts";

afterEach(unloadAll);

const TOOL = "imperium_idea_add";
const IDEA = { title: "Тёмная тема", text: "Сделать тёмную тему" };
type Owned = Awaited<ReturnType<typeof owned>>;

/** Проект `П` привязан к проекту BB `p1`, конвейер «Разработка» записан. */
async function linked(): Promise<Owned> {
  const t = await owned();
  const port = sql(t.h);
  port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('b1', 'p1', ?, 'p1', 'active', 1, 1, 'seed')", [meta(t.h, "node_id")]);
  if (port.get("SELECT 1 AS x FROM pipeline WHERE id = 'development'") === undefined) {
    createUnitOfWork(port, () => null).run((tx) => {
      const { id, name, definition } = developmentPipeline((family) => ({ provider_id: "claude-code", model_id: `claude-${family}-5-6` }));
      if (!saveVersion(tx, { id, name, definition, base_version: 0 }, { actor: "seed", now: 1 }).ok) throw new Error("pipeline");
    });
  }
  return t;
}

const thread = (t: Owned, from: { parentThreadId?: string; sourceThreadId?: string } = {}) =>
  t.h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null, ...from });
const ordinary = (t: Owned, parentThreadId?: string) => thread(t, parentThreadId === undefined ? {} : { parentThreadId });
const say = async (t: Owned, threadId: string, input: object = IDEA, projectId?: string) => {
  const answer = await t.h.callTool(TOOL, input, { threadId, ...(projectId === undefined ? {} : { projectId }) });
  return { error: answer.isError === true, text: answer.content[0].text as string };
};
const runs = (t: Owned) => sql(t.h).all<{ campaign_id: string; state: string }>("SELECT campaign_id, state FROM pipeline_run").map((row) => ({ ...row }));

describe("imperium_idea_add: выдача", () => {
  it("обычному треду — только он; без единого привязанного проекта — ничего", async () => {
    const bare = await owned();
    expect(bare.h.configure(ordinary(bare), "claude-code").tools).toEqual([]);
    await unloadAll();
    const t = await linked();
    expect(t.h.configure(ordinary(t), "claude-code")).toEqual({ tools: [TOOL], skills: [] });
  });

  it("треду исполнителя, его подтреду и тредам плагина — нет", async () => {
    const t = await linked();
    const executor = seedExecutor(t);
    const tools = (threadId: string, seen: Parameters<Owned["h"]["configure"]>[2] = {}) => t.h.configure(threadId, "claude-code", seen).tools;
    expect(tools(executor)).not.toContain(TOOL);
    expect(tools(ordinary(t), { parentThreadId: executor })).not.toContain(TOOL);
    expect(tools(ordinary(t), { pluginId: "imperium" })).toEqual([]);
    expect(tools(ordinary(t), { pluginMetadata: { imperium: { kind: "mirror" } } })).toEqual([]);
  });

  it("родство с исполнителем — до корня: внуку, ответвлению внука и их подтредам — нет", async () => {
    const t = await linked();
    const executor = seedExecutor(t);
    // Сессии стартуют по порядку родства: тред заводит подтреды лишь из своей сессии.
    const start = (threadId: string, seen: Parameters<Owned["h"]["configure"]>[2] = {}) => t.h.configure(threadId, "claude-code", seen).tools;
    start(executor, { pluginId: "imperium" });
    const child = ordinary(t, executor);
    expect(start(child, { parentThreadId: executor })).not.toContain(TOOL);
    const grandchild = ordinary(t, child);
    expect(start(grandchild, { parentThreadId: child })).not.toContain(TOOL);
    const fork = thread(t, { sourceThreadId: grandchild });
    expect(start(fork, { sourceThreadId: grandchild })).not.toContain(TOOL);
    expect(start(ordinary(t, fork), { parentThreadId: fork })).not.toContain(TOOL);
    // Обычное родство не задето.
    const own = ordinary(t);
    start(own);
    expect(start(ordinary(t, own), { parentThreadId: own })).toEqual([TOOL]);
  });

  it("главному треду заявки — нет", async () => {
    const t = await linked();
    const main = ordinary(t);
    expect(t.h.configure(main, "claude-code", { pluginMetadata: { imperium: { kind: "main", run: "c1" } } }).tools).toEqual([]);
    t.h.fake.controls.setPluginMetadata(main, { imperium: { kind: "main", run: "c1" } });
    expect((await say(t, main)).error).toBe(true);
    expect(runs(t)).toEqual([]);
  });

  it("контекста в чужой тред добавляет мало: описание в две строки и три параметра", async () => {
    const t = await linked();
    const size = JSON.stringify(t.h.toolSchema(TOOL)).length + t.h.toolDescription(TOOL).length;
    expect(t.h.toolDescription(TOOL).split("\n")).toHaveLength(2);
    expect(size).toBeLessThan(700);
  });
});

describe("imperium_idea_add: вызов", () => {
  it("кладёт идею в бэклог проекта треда и отвечает номером", async () => {
    const t = await linked();
    const answer = await say(t, ordinary(t));
    const [run] = runs(t);
    expect(run!.state).toBe("backlog");
    expect(answer).toEqual({
      error: false, text: `Идея записана в Бэклог проекта «П», номер ${run!.campaign_id}. Отдать в работу, править и удалить её может только владелец на доске.`,
    });
    expect(await t.h.callRpc("view.cards", {})).toMatchObject({ ok: true, value: { ideas: [{ runId: run!.campaign_id, source: "chat", title: "Тёмная тема" }] } });
  });

  it("повтор того же вызова отвечает прежним номером и ничего не пишет", async () => {
    const t = await linked();
    const from = ordinary(t);
    await say(t, from);
    const [run] = runs(t);
    expect(await say(t, from)).toEqual({ error: false, text: `Такая идея уже есть в Бэклоге проекта «П», номер ${run!.campaign_id}: вторую не записываю.` });
    expect(runs(t)).toHaveLength(1);
  });

  it("проект треда не связан с Империумом — отказ словами, записей нет", async () => {
    const t = await linked();
    expect(await say(t, ordinary(t), IDEA, "bb-other")).toEqual({
      error: true, text: "Проект этого треда не связан с Империумом: идею записать некуда. Назови проект Империума в project или попроси владельца привязать проект.",
    });
    expect(runs(t)).toEqual([]);
  });

  it("из треда исполнителя и его подтреда — отказ, записей нет", async () => {
    const t = await linked();
    const executor = seedExecutor(t);
    const refused = { error: true, text: "Этот тред работает по карточке Империума: идеи из него не записываются." };
    expect(await say(t, executor)).toEqual(refused);
    expect(await say(t, ordinary(t, executor))).toEqual(refused);
    expect(runs(t)).toEqual([]);
  });

  it("внук исполнителя и ответвление от него — отказ и без выдачи: цепочка читается до корня", async () => {
    const t = await linked();
    const executor = seedExecutor(t);
    const grandchild = ordinary(t, ordinary(t, executor));
    const refused = { error: true, text: "Этот тред работает по карточке Империума: идеи из него не записываются." };
    expect(await say(t, grandchild)).toEqual(refused);
    expect(await say(t, thread(t, { sourceThreadId: grandchild }))).toEqual(refused);
    expect(runs(t)).toEqual([]);
  });

  const UNTRACED = { error: true, text: "Не удалось проверить, откуда этот тред: родитель удалён или не читается, либо цепочка длиннее 32 тредов. Идея из него не записывается — запиши её из другого треда." };

  /** Тред, у которого `ancestors` обычных предков подряд. */
  const deep = (t: Owned, ancestors: number) => {
    let id = ordinary(t);
    for (let n = 0; n < ancestors; n++) id = ordinary(t, id);
    return id;
  };

  it("цепочка из 32 тредов читается; длиннее — окончательный отказ", async () => {
    const t = await linked();
    expect(await say(t, deep(t, 32))).toEqual(UNTRACED);
    expect(runs(t)).toEqual([]);
    expect((await say(t, deep(t, 31))).error).toBe(false);
  });

  it("предка не прочитать — окончательный отказ, записей нет", async () => {
    const t = await linked();
    const gone = ordinary(t);
    const child = ordinary(t, gone);
    t.h.fake.controls.deleteThread(gone);
    expect(await say(t, child)).toEqual(UNTRACED);
    expect(runs(t)).toEqual([]);
  });

  it("тред со своим проектом чужой не называет", async () => {
    const t = await linked();
    sql(t.h).run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p2', 'Бот', 1, 1, 'seed')");
    sql(t.h).run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('b2', 'p2', ?, 'bb-bot', 'active', 1, 1, 'seed')", [meta(t.h, "node_id")]);
    expect(await say(t, ordinary(t), { ...IDEA, project: "Бот" })).toEqual({
      error: true, text: "У этого треда свой проект: идея пишется только в него. Убери project.",
    });
    expect(runs(t)).toEqual([]);
  });

  it("тред не прочитан — отказ, записей нет", async () => {
    const t = await linked();
    expect(await say(t, "th-нет")).toEqual({ error: true, text: "Не удалось проверить тред: идея не записана. Повтори вызов." });
    expect(runs(t)).toEqual([]);
  });
});
