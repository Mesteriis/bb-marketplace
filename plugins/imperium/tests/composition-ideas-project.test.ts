import { mkdirSync, readdirSync } from "node:fs";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { collectRepoFacts } from "../src/adapters/bb/projects-repo-facts-host.ts";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { host, owned, sql, start, unloadAll } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { bbOfSource, createSandbox } from "./support/p3c-repo-facts.ts";

const fault = vi.hoisted(() => ({ command: "", rename: "" }));

vi.mock("node:fs/promises", async (actual) => {
  const fs = await actual<typeof import("node:fs/promises")>();
  return { ...fs, rename: (async (from, to) => {
    await fs.rename(from, to);
    if (to === fault.rename) {
      fault.rename = "";
      throw new Error("прервано после переименования");
    }
  }) as typeof fs.rename };
});

vi.mock("../src/adapters/bb/projects-repo-facts-host.ts", async (actual) => {
  const git = await actual<typeof import("../src/adapters/bb/projects-repo-facts-host.ts")>();
  return { ...git, createGitLaunch: (...args: Parameters<typeof git.createGitLaunch>) => {
    const exec = git.createGitLaunch(...args);
    return (async (args, options) => {
      const result = await exec(args, options);
      if (fault.command && args.includes(fault.command)) {
        fault.command = "";
        throw new Error("прервано после Git");
      }
      return result;
    }) satisfies ReturnType<typeof git.createGitLaunch>;
  } };
});

const roots: ReturnType<typeof createSandbox>[] = [];
afterEach(async () => {
  fault.command = "";
  fault.rename = "";
  await unloadAll();
  for (const root of roots.splice(0)) root.close();
  vi.unstubAllEnvs();
});
afterAll(disposeStorageHosts);

async function world() {
  const root = createSandbox();
  roots.push(root);
  const projects = new Map<string, { id: string; name: string; updatedAt?: number; sources: { id: string; type: string; hostId: string; path: string }[] }>();
  let loseAnswer = false;
  let movedSource: string | undefined;
  const create = vi.fn(async ({ name, source }: { name: string; source: { type: string; hostId: string; path: string } }) => {
    const id = `bb-ideas-${projects.size + 1}`;
    const project = { id, name, updatedAt: 1, sources: [{ id: `source-${id}`, ...source }] };
    projects.set(id, project);
    if (loseAnswer) {
      loseAnswer = false;
      throw new Error("ответ потерян");
    }
    return project;
  });
  const options = {
    areas: {
      system: { config: async () => ({ serverId: "s1", primaryHostId: "host-own" }) },
      projects: {
        create, list: async () => [...projects.values()], get: async ({ projectId }: { projectId: string }) => {
          const found = projects.get(projectId);
          return found && movedSource ? { ...found, sources: found.sources.map((s) => ({ ...s, path: movedSource })) } : found;
        },
      },
    },
  };
  const t = await owned({}, options);
  const connectHost = (h: typeof t.h) => { h.bb.hosts.experimental_client = (() => ({
    call: async (name: string, input: { path: string; anchorCommit?: string }) =>
      name === "requestBranchAuthor" ? { ok: true, author: null } : collectRepoFacts(input),
  })) as unknown as typeof t.h.bb.hosts.experimental_client; };
  connectHost(t.h);
  let live = t.h;
  const restart = async () => {
    await live.unload();
    live = host(t.h.storageHost, { ...options, repo: bbOfSource(t.source, sql(t.h).get<{value:string}>("SELECT value FROM meta WHERE key = 'node_id'")!.value) });
    connectHost(live);
    await start(live);
  };
  const port = sql(t.h);
  const saved = createUnitOfWork(port, () => null).run((tx) => {
    const { definition } = developmentPipeline((family) => ({ provider_id: "claude-code", model_id: `claude-${family}-5-5` }));
    const stages = definition.stages.map((s) => s.kind === "owner" ? { ...s, decision: "new-project" } : s);
    tx.run("INSERT INTO pipeline (id, name, state, head_version, seq, created_at, updated_at, created_by) VALUES ('copy', 'Проба', 'active', 1, 21, 1, 1, 'seed'), ('regular', 'Обычная', 'active', 1, 22, 1, 1, 'seed'), ('short', 'Короткая', 'active', 1, 23, 1, 1, 'seed')");
    tx.run("INSERT INTO pipeline_version (pipeline_id, version, body_json, created_at, updated_at, created_by) VALUES ('copy', 1, ?, 1, 1, 'seed'), ('regular', 1, ?, 1, 1, 'seed'), ('short', 1, ?, 1, 1, 'seed')",
      [JSON.stringify({ ...definition, stages }), JSON.stringify(definition), JSON.stringify({ ...definition, stages: stages.filter((s) => s.kind === "owner") })]);
  });
  expect(saved.ok).toBe(true);
  const path = root.path("Идеи");
  const setPath = (ideasDirectory: string) => t.h.storageHost.settings.experimental_set({ ideasDirectory });
  await setPath(path);
  const call = (name: string, input: Parameters<typeof t.command>[1]) => {
    const body = t.command(name, input);
    return live.callRpc(name, { command_id: body.command_id, scope: body.scope, payload: body.payload, correlation_id: body.correlation_id,
      ...(body.expected_rev === undefined ? {} : { expected_rev: body.expected_rev }), owner_proof: t.proofOf(body) });
  };
  const send = (title: string, pipeline_id = "copy", start = false) => call("pipeline.run.create", {
    scope: {}, payload: { pipeline_id, title, text: "Сделать прототип", start },
  });
  return { root, path, create, send, t, port, setPath, projects, call, restart,
    loseNextAnswer: () => { loseAnswer = true; }, moveSource: (path: string) => { movedSource = path; } };

}

describe("первая идея на общей доске", () => {
  it.each(["/", "/."])("настройка с окончанием %s указывает на тот же каталог", async (suffix) => {
    const w = await world();
    await w.setPath(w.path + suffix);
    expect(await w.send("Первая")).toMatchObject({ status: "ok" });
    expect(w.projects.get("bb-ideas-1")?.sources[0]?.path).toBe(w.path);
    expect(readdirSync(w.root.root)).toEqual(["Идеи"]);
  });

  it("новая настройка позволяет создать «Идеи» после прерванной подготовки на старом пути", async () => {
    const w = await world();
    fault.command = "init";
    expect(await w.send("Первая")).toMatchObject({ status: "rejected", error: { code: "ideas_unavailable" } });
    const next = w.root.path("Новые идеи");
    await w.setPath(next);
    await w.restart();
    expect(await w.send("Вторая")).toMatchObject({ status: "ok" });
    expect(w.projects.get("bb-ideas-1")?.sources[0]?.path).toBe(next);
    expect(readdirSync(w.root.root)).toEqual(["Новые идеи"]);
  });

  it("смена настройки после потерянного ответа BB оставляет прежние «Идеи» служебными", async () => {
    const w = await world();
    w.loseNextAnswer();
    expect(await w.send("Первая")).toMatchObject({ status: "rejected", error: { code: "ideas_unavailable", params: { step: "bb_project" } } });
    await w.setPath(w.root.path("Новые идеи"));
    expect(await w.send("Вторая")).toMatchObject({ status: "ok" });
    expect(await w.t.h.callRpc("projects.candidates", {})).toEqual({ ok: true, value: [] });
    await w.setPath(w.path);
    expect(await w.send("Третья")).toMatchObject({ status: "ok" });
    expect(w.create).toHaveBeenCalledTimes(2);
  });
  it("две заявки копии используют один пустой Git, один проект BB и одну привязку", async () => {
    const w = await world();
    const [first, second] = await Promise.all([w.send("Первая"), w.send("Вторая")]);
    expect(first).toMatchObject({ status: "ok" });
    expect(second).toMatchObject({ status: "ok" });
    expect(readdirSync(w.root.root)).toEqual(["Идеи"]);
    expect(await w.root.git(w.path, "rev-list", "--count", "HEAD")).toBe("1");
    expect(await w.root.git(w.path, "ls-tree", "-r", "--name-only", "HEAD")).toBe("");
    expect(w.create).toHaveBeenCalledExactlyOnceWith({ name: "Идеи", source: { type: "local_path", hostId: "host-own", path: w.path } });
    expect(w.port.all("SELECT bb_project_id, state FROM project_binding")).toEqual([{ bb_project_id: "bb-ideas-1", state: "active" }]);
    expect(w.port.all("SELECT c.title, b.bb_project_id FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id JOIN project_binding b ON b.project_id = c.project_id ORDER BY c.title"))
      .toEqual([{ title: "Вторая", bb_project_id: "bb-ideas-1" }, { title: "Первая", bb_project_id: "bb-ideas-1" }]);
    expect(await w.t.h.callRpc("projects.list", {})).toMatchObject({ ok: true, value: [{ id: "p1" }] });
    expect(await w.t.h.callRpc("projects.candidates", {})).toMatchObject({ ok: true, value: [] });
  });

  it("занятый путь оставляет нетронутым", async () => {
    const w = await world();
    mkdirSync(w.path);
    w.root.write(w.root.path("Идеи", "keep.txt"), "оставить");
    expect(await w.send("Первая")).toMatchObject({ status: "rejected", error: { code: "ideas_path_taken", params: { path: w.path } } });
    expect(readdirSync(w.path)).toEqual(["keep.txt"]);
    expect(w.root.read(w.root.path("Идеи", "keep.txt"))).toBe("оставить");
    expect(w.create).toHaveBeenCalledTimes(0);
    expect(w.port.all("SELECT campaign_id FROM pipeline_run")).toEqual([]);
  });

  it("смена настройки оставляет старую заявку на своей привязке", async () => {
    const w = await world();
    const first = await w.send("Старая");
    expect(first).toMatchObject({ status: "ok" });
    await w.setPath(w.root.path("Другие идеи"));
    expect(await w.send("Новая")).toMatchObject({ status: "ok" });
    expect(w.port.all("SELECT c.title, b.bb_project_id FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id JOIN project_binding b ON b.project_id = c.project_id ORDER BY c.title"))
      .toEqual([{ title: "Новая", bb_project_id: "bb-ideas-2" }, { title: "Старая", bb_project_id: "bb-ideas-1" }]);
    expect(await w.t.h.callRpc("view.run", { runId: first.entity_refs[0].id })).toMatchObject({ ok: true, value: { run: { title: "Старая" } } });
  });

  it("обычный конвейер без проекта не создаёт служебный", async () => {
    const w = await world();
    expect(await w.send("Обычная", "regular")).toMatchObject({ status: "rejected", error: { code: "scope_required" } });
    expect(w.create).toHaveBeenCalledTimes(0);
  });
  it("сразу отдаёт заявку в работу и закрепляет версию", async () => {
    const w = await world();
    expect(await w.send("Прототип", "short", true)).toMatchObject({ status: "ok" });
    expect(w.port.all("SELECT pipeline_id, state, version FROM pipeline_run")).toEqual([{ pipeline_id: "short", state: "running", version: 1 }]);
  });

  it("после потерянного ответа на создание BB повтор использует уже созданный проект", async () => {
    const w = await world();
    w.loseNextAnswer();
    expect(await w.send("Первая")).toMatchObject({ status: "rejected", error: { code: "ideas_unavailable", params: { step: "bb_project" } } });
    expect(w.port.all("SELECT campaign_id FROM pipeline_run")).toEqual([]);
    expect(await w.t.h.callRpc("projects.candidates", {})).toEqual({ ok: true, value: [] });
    expect(await w.send("Первая")).toMatchObject({ status: "ok" });
    expect(w.create).toHaveBeenCalledTimes(1);
    expect(w.port.all("SELECT bb_project_id FROM project_binding")).toEqual([{ bb_project_id: "bb-ideas-1" }]);
  });

  it("чтение пути берёт родителя последнего местного проекта и не создаёт каталог", async () => {
    const w = await world();
    vi.stubEnv("HOME", w.root.root);
    await w.setPath("");
    expect(await w.t.h.callRpc("projects.ideas", {})).toEqual({ ok: true, value: { path: w.root.path("Projects", "Идеи"), pipelineIds: ["copy", "short"] } });
    w.projects.set("bb-local", { id: "bb-local", name: "Обычный", sources: [{ id: "local", type: "local_path", hostId: "host-own", path: w.root.path("Рядом", "Обычный") }] });
    expect(await w.t.h.callRpc("projects.ideas", {})).toEqual({ ok: true, value: { path: w.root.path("Projects", "Идеи"), pipelineIds: ["copy", "short"] } });
    mkdirSync(w.root.path("Рядом"));
    expect(await w.t.h.callRpc("projects.ideas", {})).toEqual({ ok: true, value: { path: w.root.path("Рядом", "Идеи"), pipelineIds: ["copy", "short"] } });
    expect(readdirSync(w.root.path("Рядом"))).toEqual([]);
  });

  it("служебный проект не участвует в выборе цели задачи и в запасном выборе из чата", async () => {
    const w = await world();
    expect(await w.send("Первая")).toMatchObject({ status: "ok" });
    expect(await w.t.h.callRpc("view.create_targets", {})).toMatchObject({ ok: true, value: { targets: [{ projectId: "p1", campaignId: "c1" }] } });
    const threadId = w.t.h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
    const answer = await w.t.h.callTool("imperium_idea_add", { title: "Вторая", text: "Сделать ещё", project: "Идеи" }, { threadId });
    expect(answer.isError).toBe(true);
    expect(w.port.all("SELECT pipeline_id FROM pipeline_run")).toEqual([{ pipeline_id: "copy" }]);
  });

  it("подмена источника после создания BB отказывает до привязки", async () => {
    const w = await world();
    const foreign = await w.root.repo("Чужой");
    await w.root.commit(foreign, "начало");
    w.moveSource(foreign);
    expect(await w.send("Первая")).toMatchObject({ status: "rejected", error: { code: "repo_facts_unavailable", params: { reason: "source_changed" } } });
    expect(w.port.all("SELECT bb_project_id FROM project_binding")).toEqual([]);
  });

  it.each(["глубина Git", "ссылка"])("нельзя создавать каталог через %s", async (kind) => {
    const w = await world();
    const foreign = kind === "глубина Git" ? await w.root.repo("Чужой") : w.root.path("Чужой");
    if (kind === "ссылка") mkdirSync(foreign);
    const parent = w.root.path("Чужой", "Вложенный");
    mkdirSync(parent);
    w.root.link(parent, w.root.path("Ссылка"));
    const path = kind === "глубина Git" ? w.root.path("Чужой", "Вложенный", "Идеи") : w.root.path("Ссылка", "Идеи");
    await w.setPath(path);
    expect(await w.send("Первая")).toMatchObject({ status: "rejected", error: { code: "ideas_path_taken" } });
    expect(readdirSync(parent)).toEqual([]);
  });

  it("сверяет занятость со вторым источником обычного проекта", async () => {
    const w = await world();
    w.projects.set("bb-own", { id: "bb-own", name: "Обычный", sources: [
      { id: "a", type: "local_path", hostId: "host-own", path: w.root.path("Работа") },
      { id: "b", type: "local_path", hostId: "host-own", path: w.path },
    ] });
    expect(await w.send("Первая")).toMatchObject({ status: "rejected", error: { code: "ideas_path_taken" } });
    expect(w.root.exists(w.path)).toBe(false);
  });

  it("после перезапуска завершает подготовку по прежнему автоматическому пути", async () => {
    const w = await world();
    vi.stubEnv("HOME", w.root.root);
    await w.setPath("");
    w.loseNextAnswer();
    expect(await w.send("Первая")).toMatchObject({ status: "rejected", error: { code: "ideas_unavailable" } });
    mkdirSync(w.root.path("Новое место"));
    w.projects.set("bb-newer", { id: "bb-newer", name: "Обычный", updatedAt: 100, sources: [{ id: "src", type: "local_path", hostId: "host-own", path: w.root.path("Новое место", "Проект") }] });
    await w.restart();
    expect(await w.send("Вторая")).toMatchObject({ status: "ok" });
    expect(w.create).toHaveBeenCalledTimes(1);
    expect(w.port.all("SELECT bb_project_id FROM project_binding")).toEqual([{ bb_project_id: "bb-ideas-1" }]);
    expect(readdirSync(w.root.path("Новое место"))).toEqual([]);
  });

  it.each(["init", "commit"])("повтор после обрыва Git на %s готовит каталог заново", async (boundary) => {
    const w = await world();
    fault.command = boundary;
    expect(await w.send("Первая")).toMatchObject({ status: "rejected", error: { code: "ideas_unavailable" } });
    expect(readdirSync(w.root.root)).toEqual([]);
    await w.restart();
    expect(await w.send("Вторая")).toMatchObject({ status: "ok" });
    expect(w.create).toHaveBeenCalledTimes(1);
    expect(await w.root.git(w.path, "rev-list", "--count", "HEAD")).toBe("1");
  });

  it("потерянный ответ после переименования сверяет вершину и продолжает регистрацию", async () => {
    const w = await world();
    fault.rename = w.path;
    expect(await w.send("Первая")).toMatchObject({ status: "rejected", error: { code: "ideas_unavailable" } });
    const head = await w.root.git(w.path, "rev-parse", "HEAD");
    expect(w.create).toHaveBeenCalledTimes(0);
    await w.restart();
    expect(await w.send("Вторая")).toMatchObject({ status: "ok" });
    expect(await w.root.git(w.path, "rev-parse", "HEAD")).toBe(head);
    expect(w.create).toHaveBeenCalledTimes(1);
    expect(readdirSync(w.root.root)).toEqual(["Идеи"]);
  });

  it("после обрыва не принимает подготовленный путь с чужим содержимым", async () => {
    const w = await world();
    fault.rename = w.path;
    expect(await w.send("Первая")).toMatchObject({ status: "rejected", error: { code: "ideas_unavailable" } });
    w.root.write(w.root.path("Идеи", "keep.txt"), "оставить");
    await w.restart();
    expect(await w.send("Вторая")).toMatchObject({ status: "rejected", error: { code: "ideas_path_taken" } });
    expect(w.root.read(w.root.path("Идеи", "keep.txt"))).toBe("оставить");
    expect(w.create).toHaveBeenCalledTimes(0);
  });

  it("отсутствующий явно заданный родитель не создаётся", async () => {
    const w = await world();
    await w.setPath(w.root.path("Тут пусто", "Идеи"));
    expect(await w.send("Первая")).toMatchObject({ status: "rejected", error: { code: "ideas_unavailable", params: { step: "directory" } } });
    expect(w.root.exists(w.root.path("Тут пусто"))).toBe(false);
  });

  it("в служебном проекте обычный конвейер нельзя назначить", async () => {
    const w = await world();
    expect(await w.send("Первая")).toMatchObject({ status: "ok" });
    const run = w.port.get<{ campaign_id: string; rev: number }>("SELECT campaign_id, rev FROM pipeline_run")!;
    expect(await w.call("pipeline.run.update", { scope: { campaign: run.campaign_id }, expected_rev: run.rev, payload: { pipeline_id: "regular" } }))
      .toMatchObject({ status: "rejected", error: { code: "project_not_bound" } });
  });

  it("обычный конвейер служебного проекта не пускается даже из старой записи", async () => {
    const w = await world();
    expect(await w.send("Первая")).toMatchObject({ status: "ok" });
    const run = w.port.get<{ campaign_id: string; rev: number }>("SELECT campaign_id, rev FROM pipeline_run")!;
    w.port.run("UPDATE pipeline_run SET pipeline_id = 'regular' WHERE campaign_id = ?", [run.campaign_id]);
    expect(await w.call("pipeline.run.start", { scope: { campaign: run.campaign_id }, expected_rev: run.rev, payload: {} }))
      .toMatchObject({ status: "rejected", error: { code: "project_not_bound" } });
    expect(w.port.all("SELECT state FROM pipeline_run")).toEqual([{ state: "backlog" }]);
  });

  it("при возобновлении Git не захватывает чужое содержимое в начатом каталоге", async () => {
    const w = await world();
    fault.command = "init";
    expect(await w.send("Первая")).toMatchObject({ status: "rejected", error: { code: "ideas_unavailable" } });
    mkdirSync(w.path);
    w.root.write(w.root.path("Идеи", "keep.txt"), "оставить");
    await w.restart();
    expect(await w.send("Вторая")).toMatchObject({ status: "rejected", error: { code: "ideas_path_taken" } });
    expect(w.root.read(w.root.path("Идеи", "keep.txt"))).toBe("оставить");
    expect(w.create).toHaveBeenCalledTimes(0);
  });

});
