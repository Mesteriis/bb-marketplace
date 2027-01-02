import { readIntroductionOptions } from "../src/core/storage/pipeline-introduction.ts";
// @vitest-environment jsdom
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { createElement } from "react";
import hostEntry from "../host.ts";
import type { RepoFactsBb } from "../src/adapters/bb/projects-repo-facts.ts";
import { projectSourceKey } from "../src/adapters/bb/pipeline-files.ts";
import { saveProjectMap } from "../src/core/storage/project-map.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { createPipelineSection } from "../src/composition/pipeline.ts";
import { imperiumParts } from "../src/composition/root.ts";
import type { TransportsHostOptions } from "./support/transports-host.ts";
import { meta, owned, sql, unloadAll } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { bbOfSource, createSandbox, OWN_HOST } from "./support/p3c-repo-facts.ts";
import { anchored, facts, fakeSource, HEAD } from "./support/projects-kit.ts";
import { IntroduceDialog } from "../src/ui/projects/introduce-dialog.tsx";
import { createOwnerDesk } from "../src/ui/owner/desk.ts";
import { createCommandSender } from "../src/ui/owner/command-sender.ts";
import { createBoardShared } from "../src/ui/rpc/board-port.ts";
import { sendCommand, type PanelRpc } from "../src/ui/rpc/panel-rpc.ts";
import { projectsPort } from "../src/ui/rpc/projects-port.ts";
import { click, mount, unmountAll, until } from "./ui-shell/owner-rpc-kit.tsx";

afterEach(unloadAll);
afterEach(unmountAll);
afterAll(disposeStorageHosts);

async function introduction(hostGit?: RepoFactsBb, spawn?: TransportsHostOptions["spawn"]) {
  let tick: (() => Promise<void>) | undefined;
  const pipeline = createPipelineSection(run => {
    tick = run;
    return () => undefined;
  });
  const catalog = { refused: false };
  const git = bbOfSource(fakeSource(request => request.anchorCommit === undefined
    ? facts({ bbProjectId: request.bbProjectId }) : anchored({ bbProjectId: request.bbProjectId, headCommit: HEAD })), "fixture-node");
  const client = git.hosts.experimental_client;
  const opens = vi.fn();
  const writes = vi.fn();
  const freshness = vi.fn(async () => ({ ok: true, head: HEAD, changedPaths: ["src/a.ts"] }));
  git.hosts.experimental_client = ((options: Parameters<typeof client>[0]) => {
    const transport = client(options);
    return { ...transport, call: async (method: string, ...args: unknown[]) => {
      if (method === "readProjectInventory") return { ok: true, value: {
        commit: HEAD, dirty: false, files: [{ path: "README.md", kind: "text", lines: 1, bytes: 12 }],
      } };
      if (method === "readProjectMapChanges") return Reflect.apply(freshness, undefined, args);
      if (method === "openRequestBranch") {
        opens(args[0]);
        return { ok: true, branch: `imperium/${(args[0] as {request: string}).request}`, head: HEAD, created: true };
      }
      if (method === "putRequestFile") {
        writes(args[0]);
        return { ok: true, head: HEAD };
      }
      return Reflect.apply(transport.call, transport, [method, ...args]);
    } };
  }) as typeof client;
  const t = await owned({
    loadSnapshot: imperiumParts.loadSnapshot,
    participants: imperiumParts.participants.map(part => part.section === "pipeline" ? pipeline : part),
  }, {
    repo: hostGit ?? git,
    ...(spawn === undefined ? {} : { spawn }),
    areas: {
      providers: {
        list: async () => [{ id: "claude-code", available: true }],
        models: async () => ({ models: [{ model: "sonnet" }, { model: "opus" }], modelLoadError: null }),
      },
      skills: { list: async () => ({ skills: [] }) },
      hosts: {
        providerCliStatus: async () => ({ "claude-code": { installed: true } }),
        get: async () => ({ id: OWN_HOST, os: { version: "15.0" } }),
        pathsExist: async ({ paths }: { paths: string[] }) => ({ existence: Object.fromEntries(paths.map(path => [path, true])) }),
      },
      system: { version: async () => ({ currentVersion: "0.52.0" }), executionOptions: async ({ providerId }: { providerId?: string }) => {
      if (catalog.refused) throw new Error("каталог недоступен");
      return providerId === undefined
        ? { providers: [{ id: "claude-code", available: true }], models: [], modelLoadError: null }
        : { models: [{ id: "sonnet", model: "sonnet" }, { id: "opus", model: "opus" }], modelLoadError: null };
    } } },
  });
  const db = sql(t.h);
  await vi.waitFor(() => {
    expect(db.all("SELECT id FROM pipeline WHERE id IN ('development', 'existing-project') ORDER BY id"))
      .toEqual([{ id: "development" }, { id: "existing-project" }]);
    expect(db.all("SELECT 1 FROM host_environment")).not.toHaveLength(0);
  });
  db.run(`INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('launch.allowed_projects', '["bb-a","bb-archive"]', 1, 1, 'seed')`);
  db.run(`INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('launch.attested_providers', '["claude-code"]', 1, 1, 'seed')`);
  const introduce = () => t.signed("project.introduce", { expected_rev: 0, payload: {
    binding: { new_project_name: "Архиватор", node_id: meta(t.h, "node_id"), bb_project_id: "bb-archive" },
    wishes: ["Ускорить поиск.", "Описать резервное копирование."], map: true, review: true,
  } });
  const reread = (projectId: string, bindingId: string, scheme?: true) => t.signed("project.introduce", { scope: { project: projectId }, payload: {
    binding_id: bindingId, project_id: projectId, wishes: [], map: true, review: false, ...(scheme ? { scheme } : {}),
  } });
  return { t, db, introduce, reread, catalog, opens, writes, freshness, spawns: () => t.h.fake.calls.filter(call => call.method === "threads.spawn" && (call.args as { prompt: string }).prompt.includes("Разметка")).length, tick: () => tick!() };
}

it("project.introduce через RPC запускает знакомство с обеими галочками и сохраняет пожелания", async () => {
  const { db, introduce, opens, writes, spawns, tick } = await introduction();
  const result = await introduce();
  expect(result).toMatchObject({ status: "ok", wishRunIds: [expect.any(String), expect.any(String)], introductionRunId: expect.any(String) });
  expect(db.all("SELECT p.name, b.bb_project_id, b.state FROM project p JOIN project_binding b ON b.project_id = p.id"))
    .toEqual([{ name: "Архиватор", bb_project_id: "bb-archive", state: "active" }]);
  expect(db.all(`SELECT c.goal, r.state FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id
    WHERE c.id IN (?, ?) ORDER BY c.goal`, result.wishRunIds))
    .toEqual([{ goal: "Описать резервное копирование.", state: "backlog" }, { goal: "Ускорить поиск.", state: "backlog" }]);
  expect(db.get("SELECT pipeline_id, stage_key, state FROM pipeline_run WHERE campaign_id = ?", [result.introductionRunId]))
    .toEqual({ pipeline_id: "existing-project", stage_key: "ex-split", state: "running" });
  await vi.waitFor(async () => {
    await tick();
    expect(db.all(`SELECT t.phase, a.execution_state FROM pipeline_card c JOIN task t ON t.id = c.task_id
      LEFT JOIN execution_attempt a ON a.task_id = t.id WHERE c.campaign_id = ?`, [result.introductionRunId]))
      .toEqual([{ phase: "work", execution_state: "dispatching" }]);
    expect(spawns()).toBe(1);
  });
  expect(db.all("SELECT stage_key, kind, round FROM pipeline_card WHERE campaign_id = ?", [result.introductionRunId]))
    .toEqual([{ stage_key: "ex-split", kind: "work", round: 1 }]);
  expect(opens).toHaveBeenCalledWith(expect.objectContaining({ base: "cccccccccccccccccccccccccccccccccccccccc" }));
  expect(writes).toHaveBeenCalledWith(expect.objectContaining({
    path: `docs/imperium/${result.introductionRunId}/request.md`,
  }));

});

it("отказ каталога моделей в RPC project.introduce откатывает все записи заявки и привязки", async () => {
  const { db, introduce, catalog } = await introduction();
  const snapshot = () => ({
    projects: db.all("SELECT * FROM project"),
    bindings: db.all("SELECT * FROM project_binding"),
    campaigns: db.all("SELECT * FROM campaign"),
    contracts: db.all("SELECT * FROM product_contract_revision"),
    requirements: db.all("SELECT * FROM requirement"),
    runs: db.all("SELECT * FROM pipeline_run"),
    cards: db.all("SELECT * FROM pipeline_card"),
    profiles: db.all("SELECT * FROM agent_profile_revision"),
    effects: db.all("SELECT * FROM outbox"),
    journal: db.all("SELECT * FROM event"),
    commands: db.all("SELECT * FROM command_log"),
    introduction: db.all("SELECT * FROM meta WHERE key LIKE 'pipeline:introduction%'"),
  });
  const before = snapshot();
  catalog.refused = true;
  expect(await introduce()).toMatchObject({ status: "rejected", error: { code: "catalog_unavailable" } });
  expect(snapshot()).toEqual(before);
});


it("пуск заявки через проектную кнопку сверяет сохранённую карту одним чтением", async () => {
  const { db, introduce, reread, freshness, opens, tick, spawns } = await introduction();
  const first = await introduce();
  expect(first).toMatchObject({ status: "ok" });
  expect(freshness).not.toHaveBeenCalled();
  db.run("UPDATE pipeline_run SET state='stopped' WHERE campaign_id=?", [first.introductionRunId]);
  const binding = db.get<{ project_id: string; id: string; node_id: string }>("SELECT project_id,id,node_id FROM project_binding WHERE bb_project_id='bb-archive'")!;
  db.run(`INSERT INTO project_binding(id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by,repo_identity_hash,base_commit,git_transport)
    SELECT 'earlier',project_id,node_id,'bb-earlier','active',0,0,'seed',repo_identity_hash,base_commit,git_transport FROM project_binding WHERE id=?`, [binding.id]);
  expect(createUnitOfWork(db, () => null).run(tx => saveProjectMap(tx, {
    projectId: binding.project_id, runId: "previous", bindingId: binding.id,
    sourceKey: projectSourceKey({ type: "local_path", hostId: OWN_HOST, path: "/srv/bb-archive" }), commit: "1111111111111111111111111111111111111111", now: 10,
    map: {
      overview: "Архив", parts: [{ key: "a", title: "Приём", purpose: "Принимает файлы",
        paths: ["src/a.ts"], mainFiles: ["src/a.ts"], dependsOn: [], tests: [] }],
      howTo: { build: null, run: null, check: null, install: null }, external: [], unread: [],
    },
  }))).toMatchObject({ ok: true });
  const result = await reread(binding.project_id, binding.id);
  expect(result).toMatchObject({ status: "ok", wishRunIds: [], introductionRunId: expect.any(String) });
  expect(db.get("SELECT json_extract(value, '$.bindingId') AS binding FROM meta WHERE key=?", [`pipeline:introduction:${result.introductionRunId}`]))
    .toEqual({ binding: binding.id });
  expect(freshness).toHaveBeenCalledExactlyOnceWith(
    { path: "/srv/bb-archive", commit: "1111111111111111111111111111111111111111" },
    expect.objectContaining({ hostId: "host-own", timeoutMs: 8_000 }),
  );
  expect(db.get("SELECT stale_json,incomplete,created_at FROM project_map")).toEqual({ stale_json: '["a"]', incomplete: 0, created_at: 10 });
  await vi.waitFor(async () => {
    await tick();
    expect(spawns()).toBe(1);
  });
  expect(opens).toHaveBeenCalledWith(expect.objectContaining({ repository: "/srv/bb-archive" }));
});

async function inTwoClones(diverged: boolean, work: (fixture: {
  w: Awaited<ReturnType<typeof introduction>>; a: string; b: string; id: string; projectId: string; bindingId: string;
  git: ReturnType<typeof createSandbox>["git"];
  projectFailure: (failure: "missing" | "temporary" | "replaced" | "source" | null) => void;
}) => Promise<void>, featureAnchor: boolean | "unrelated" = false) {
  const box = createSandbox();
  const host = experimental_createHostEntryHarness(hostEntry, { experimental_paths: { dataDir: box.root, tempDir: box.root } });
  vi.stubEnv("HOME", box.root);
  vi.stubEnv("XDG_CONFIG_HOME", box.root);
  try {
    const a = await box.repo("clone-a");
    const main = await box.commit(a, "Общая история");
    if (featureAnchor) {
      await box.git(a, "checkout", "-qb", "feature");
      await box.commit(a, "Прежняя привязка вне main");
    }
    const b = box.path("clone-b");
    await box.git(box.root, "clone", "--no-hardlinks", a, b);
    if (diverged) await box.commit(b, "Коммит есть только в B");
    if (featureAnchor) {
      const tree = await box.git(b, "rev-parse", main + "^{tree}");
      const target = featureAnchor === "unrelated" ? await box.git(b, "commit-tree", tree, "-m", "Независимый корень main") : main;
      await box.git(b, "branch", "main", target);
    }
    const repo = bbOfSource(fakeSource(), "fixture-node");
    let failure: "missing" | "temporary" | "replaced" | "source" | null = null;
    repo.sdk.projects.get = (async ({ projectId }: { projectId: string }) => {
      if (projectId === "bb-archive" && failure === "missing") throw Object.assign(new Error("Проект удалён"), { status: 404, code: "not_found" });
      if (projectId === "bb-archive" && failure === "temporary") throw Object.assign(new Error("BB временно недоступен"), { status: 503, code: "unavailable" });
      return {
        id: projectId === "bb-archive" && failure === "replaced" ? "bb-replacement" : projectId, name: projectId,
        sources: [{ id: "local", type: "local_path", hostId: OWN_HOST, path: projectId === "bb-archive" && failure !== "source" ? b : a, isDefault: true }],
      };
    }) as typeof repo.sdk.projects.get;
    repo.hosts.experimental_client = (() => ({ call: host.experimental_call.bind(host) })) as unknown as typeof repo.hosts.experimental_client;
    let copyNumber = 0;
    const w = await introduction(repo, async (args, run) => {
      const environment = args.environment;
      if (environment?.type !== "host" || environment.workspace.type !== "managed-worktree" ||
        environment.workspace.baseBranch?.kind !== "named") throw new Error("Пуск не назвал ветку рабочей копии.");
      const repository = args.projectId === "bb-archive" ? b : a;
      await box.git(repository, "worktree", "add", "--detach", box.path(`copy-${++copyNumber}`), environment.workspace.baseBranch.name);
      return run();
    });
    const node_id = meta(w.t.h, "node_id");
    const first = await w.t.signed("project.bind", { payload: { new_project_name: "Два клона", node_id, bb_project_id: "bb-a" }, expected_rev: 0 });
    expect(first).toMatchObject({ status: "ok" });
    const projectId = first.entity_refs[0].id;
    const next = await w.t.signed("project.bind", {
      scope: { project: projectId }, payload: { project_id: projectId, node_id, bb_project_id: "bb-archive" }, expected_rev: 1,
    });
    expect(next).toMatchObject({ status: "ok" });
    expect(w.db.get("SELECT bb_project_id FROM project_binding WHERE project_id=? AND node_id=? AND state='active'", [projectId, node_id]))
      .toEqual({ bb_project_id: "bb-a" });
    const bindingId = next.entity_refs.find((ref: { type: string }) => ref.type === "project_binding").id;
    if (featureAnchor) repo.sdk.projects.branches = async () => ({ defaultBranch: "main" }) as never;
    const started = await w.reread(projectId, bindingId);
    if (featureAnchor === "unrelated") {
      expect(started).toMatchObject({ status: "rejected", error: { code: "repo_mismatch" } });
      return;
    }
    expect(started).toMatchObject({ status: "ok", introductionRunId: expect.any(String) });
    await work({ w, a, b, id: started.introductionRunId, projectId, bindingId, git: box.git,
      projectFailure(next) { failure = next; } });
  } finally {
    await unloadAll();
    await host.experimental_dispose();
    vi.unstubAllEnvs();
    box.close();
  }
}

it.each([["разные вершины", true], ["одинаковые вершины", false]] as const)(
  "знакомство через RPC и настоящий посев остаётся в выбранном клоне B: %s", async (_label, diverged) => {
    await inTwoClones(diverged, async ({ w, a, b, id, git }) => {
      const prefix = `refs/heads/imperium/${id}`;
      const spawned = () => w.t.h.fake.calls.filter(call => call.method === "threads.spawn").map(call => call.args);
      await vi.waitFor(async () => {
        await w.tick();
        expect(spawned()).toHaveLength(2);
      }, { timeout: 6500 });
      expect(await git(a, "for-each-ref", "--format=%(refname)", "refs/heads/imperium/")).toBe("");
      expect(await git(b, "for-each-ref", "--format=%(refname)", "refs/heads/imperium/")).toBe(prefix);
      const copies = async (path: string) => (await git(path, "worktree", "list", "--porcelain")).split("\n")
        .filter(line => line.startsWith("worktree ")).length;
      expect([await copies(a), await copies(b)]).toEqual([1, 3]);
      expect(spawned()).toEqual([expect.objectContaining({ projectId: "bb-archive" }), expect.objectContaining({ projectId: "bb-archive" })]);
      expect(w.db.get("SELECT stage_key, kind FROM pipeline_card WHERE campaign_id=?", [id]))
        .toEqual({ stage_key: "ex-split", kind: "work" });
      expect(await git(b, "ls-tree", "-r", "--name-only", `imperium/${id}`)).toContain(`docs/imperium/${id}/inventory.json`);
    });
  },
);

it("отвязка после назначения навсегда закрывает продолжение, остановка позволяет начать заново", async () => {
  await inTwoClones(true, async ({ w, a, b, id, projectId, bindingId, git }) => {
    w.db.run(`UPDATE meta SET value='[]' WHERE key='launch.allowed_projects'`);
    await vi.waitFor(async () => {
      await w.tick();
      expect(w.db.get("SELECT phase,current_assignment_id FROM task WHERE campaign_id=?", [id]))
        .toEqual({ phase: "ready", current_assignment_id: expect.any(String) });
    }, { timeout: 5000 });
    expect(await w.t.signed("project.unbind", { scope: { project: projectId }, payload: { binding_id: bindingId }, expected_rev: 1 }))
      .toMatchObject({ status: "ok" });
    // Успеваем вернуть ту же пару до следующего такта. Старое знакомство всё равно потеряло привязку.
    expect(await w.t.signed("project.bind", { scope: { project: projectId }, expected_rev: 2,
      payload: { project_id: projectId, node_id: meta(w.t.h, "node_id"), bb_project_id: "bb-archive" },
    })).toMatchObject({ status: "ok", entity_refs: expect.arrayContaining([{ type: "project_binding", id: bindingId, rev: 3 }]) });
    w.db.run(`UPDATE meta SET value='["bb-a","bb-archive"]' WHERE key='launch.allowed_projects'`);
    const calls = () => w.t.h.fake.calls.filter(call => call.method === "threads.spawn").length;
    const before = calls();
    await w.tick();
    await w.tick();
    expect(await w.t.h.callRpc("view.run", { runId: id })).toMatchObject({ ok: true, value: {
      run: { state: "waiting_owner", waiting: { reason: "introduction_binding_lost", actions: ["stop"] } },
    } });
    const run = () => w.db.get<{ rev: number; state: string; wait_since: number }>("SELECT rev,state,wait_since FROM pipeline_run WHERE campaign_id=?", [id])!;
    const held = run();
    const card = w.db.get<{ task_id: string; rev: number }>("SELECT task_id,rev FROM pipeline_card WHERE campaign_id=?", [id])!;
    for (const [command, payload, expected_rev] of [
      ["resume", {}, held.rev], ["pause", {}, held.rev], ["repeat", { stage_key: "ex-split" }, held.rev],
      ["repeat", { card_id: card.task_id }, card.rev], ["return", { stage_key: "ex-split", note: "Переделать" }, held.rev],
    ] as const) {
      expect(await w.t.signed(`pipeline.run.${command}`, { scope: { campaign: id }, payload, expected_rev }))
        .toMatchObject({ status: "rejected", error: { code: "introduction_binding_lost" } });
    }
    await w.tick();
    expect(run()).toEqual(held);
    expect(calls()).toBe(before);
    expect(await git(a, "for-each-ref", "--format=%(refname)", "refs/heads/imperium/")).toBe("");
    expect(await w.t.signed("pipeline.run.stop", { scope: { campaign: id }, payload: {}, expected_rev: held.rev }))
      .toMatchObject({ status: "ok" });
    expect(run().state).toBe("stopped");
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const rpc: PanelRpc = { call: (method, input) => w.t.h.callRpc(method, input) };
    const sender = createCommandSender(createOwnerDesk(), (command, proof) => sendCommand(rpc, command, proof));
    const shared = createBoardShared();
    const close = vi.fn();
    const { host, unmount } = mount(createElement(IntroduceDialog, {
      port: projectsPort(rpc, sender, shared, shared.stale), onClose: close, onAnswer: () => undefined,
      existing: { projectId, bindingId, bbProjectId: "bb-archive", flags: { map: true, review: false } },
    }));
    await until(() => expect(host.textContent).toContain("Файлов:"));
    await click(host.querySelector<HTMLButtonElement>('button[type="submit"]'));
    await until(() => expect(close).toHaveBeenCalledOnce());
    unmount();
    const next = w.db.get<{ id: string; state: string }>(`SELECT r.campaign_id AS id,r.state FROM pipeline_run r
      JOIN campaign c ON c.id=r.campaign_id WHERE r.pipeline_id='existing-project' AND c.project_id=? AND r.campaign_id<>?`, [projectId, id]);
    expect(next).toEqual({ id: expect.any(String), state: "running" });
    await vi.waitFor(async () => {
      await w.tick();
      const state = w.db.get("SELECT state,wait_reason,wait_params_json,main_thread FROM pipeline_run WHERE campaign_id=?", [next!.id]);
      expect(calls(), JSON.stringify({ state, logs: w.t.h.logs.slice(-5) })).toBe(before + 2);
    }, { timeout: 6500 });
    expect(await git(b, "for-each-ref", "--format=%(refname)", `refs/heads/imperium/${next!.id}`))
      .toBe(`refs/heads/imperium/${next!.id}`);
  });
});

it.each(["missing", "replaced", "source"] as const)("постоянная потеря проекта BB (%s) заметна за два такта при ref_state=ok", async failure => {
  await inTwoClones(failure !== "source", async ({ w, a, b, id, bindingId, git, projectFailure }) => {
    projectFailure(failure);
    await w.tick();
    await w.tick();
    expect(w.db.get("SELECT ref_state FROM project_binding WHERE id=?", [bindingId])).toEqual({ ref_state: "ok" });
    expect(await w.t.h.callRpc("view.run", { runId: id })).toMatchObject({ ok: true, value: {
      run: { state: "waiting_owner", waiting: { reason: "introduction_binding_lost", actions: ["stop"] } },
    } });
    projectFailure(null);
    await w.tick();
    for (const clone of [a, b]) expect(await git(clone, "for-each-ref", "--format=%(refname)", "refs/heads/imperium/")).toBe("");
    expect(w.t.h.fake.calls.filter(call => call.method === "threads.spawn")).toEqual([]);
  });
});

it("временный отказ BB оставляет знакомство в работе, после восстановления пуск идёт сам", async () => {
  await inTwoClones(true, async ({ w, id, projectFailure }) => {
    projectFailure("temporary");
    await w.tick();
    await w.tick();
    expect(w.db.get("SELECT state,wait_reason FROM pipeline_run WHERE campaign_id=?", [id])).toEqual({ state: "running", wait_reason: null });
    expect(w.t.h.fake.calls.filter(call => call.method === "threads.spawn")).toEqual([]);
    projectFailure(null);
    await vi.waitFor(async () => { await w.tick(); expect(w.spawns()).toBe(1); }, { timeout: 6500 });
  });
});

it("смена источника после посева фоновой заявки останавливает её до пуска даже при одинаковом HEAD", async () => {
  await inTwoClones(false, async ({ w, a, b, id, projectId, bindingId, git, projectFailure }) => {
    const { queueMapRefresh } = await import("../src/core/storage/project-map-refresh.ts");
    const base = await git(b, "rev-parse", "HEAD");
    const sourceKey = projectSourceKey({ hostId: OWN_HOST, path: b, type: "local_path" });
    // Удалённый diff включает изменение уже описанного файла.
    const { writeFileSync } = await import("node:fs");
    writeFileSync(b + "/README.md", "Изменённый файл\n");
    await git(b, "add", "README.md");
    await git(b, "commit", "-qm", "Обновление части");
    await git(a, "fetch", b, "HEAD");
    await git(a, "merge", "--ff-only", "FETCH_HEAD");
    expect(await git(a, "rev-parse", "HEAD")).toBe(await git(b, "rev-parse", "HEAD"));
    const uow = createUnitOfWork(w.db, () => null);
    expect(uow.run(tx => {
      tx.run("UPDATE pipeline_run SET state='stopped' WHERE campaign_id=?", [id]);
      saveProjectMap(tx, { projectId, runId: id, bindingId, sourceKey, commit: base, now: 10,
        map: { overview: "Архив", parts: [{ key: "a", title: "Чтение", purpose: "Описание", paths: ["README.md"],
          mainFiles: ["README.md"], dependsOn: [], tests: [] }], howTo: { build: null, run: null, check: null, install: null }, external: [], unread: [] } });
      queueMapRefresh(tx, id, { actor: "pipeline", now: 1000 });
    })).toMatchObject({ ok: true });
    const refresh = () => w.db.get<{ id: string }>("SELECT campaign_id AS id FROM pipeline_run WHERE pipeline_id='existing-project' AND campaign_id<>?", [id]);
    await w.tick();
    await vi.waitFor(() => expect(refresh()?.id).toBeDefined(), { timeout: 5000 });
    const runId = refresh()!.id;
    projectFailure("source");
    await w.tick();
    await w.tick();
    const prefix = "refs/heads/imperium/" + runId;
    for (const clone of [a, b]) expect(await git(clone, "for-each-ref", "--format=%(refname)", prefix)).toBe("");
    expect(w.t.h.fake.calls.filter(call => call.method === "threads.spawn")).toEqual([]);
    expect(w.db.get("SELECT state FROM pipeline_run WHERE campaign_id=?", [runId])).toEqual({ state: "stopped" });
    expect(w.db.get("SELECT value FROM meta WHERE key=?", ["project-map-refresh:" + projectId])).toBeUndefined();
    expect(w.db.get("SELECT json_extract(value,'$.sourceKey') AS source FROM meta WHERE key=?", ["pipeline:introduction:" + runId])).toEqual({ source: sourceKey });
  });
});


it("повторное знакомство принимает якорь feature и выбирает вершину main", async () => {
  await inTwoClones(false, async ({ w, b, id, git }) => {
    const expected = await git(b, "rev-parse", "refs/heads/main");
    expect(readIntroductionOptions(w.db, id)).toMatchObject({ commit: expected, map: true, review: false });
    expect(await git(b, "branch", "--show-current")).toBe("feature");
  }, true);
});

it("повторное знакомство отказывает, если якорь есть, но у main независимый корень", async () => {
  await inTwoClones(false, async () => { throw new Error("Знакомство должно быть отклонено до пуска"); }, "unrelated");
});

it("project.scheme.compose требует карту, запускает одного архитектора и отказывает второму запуску", async () => {
  const w = await introduction();
  const added = await w.introduce();
  expect(added.status).toBe("ok");
  w.db.run("UPDATE pipeline_run SET state='stopped' WHERE campaign_id=?", [added.introductionRunId]);
  const projectId = w.db.get<{ id: string }>("SELECT id FROM project WHERE name='Архиватор'")!.id;
  const bindingId = w.db.get<{ id: string }>("SELECT id FROM project_binding WHERE project_id=?", [projectId])!.id;
  const compose = () => w.t.signed("project.scheme.compose", { scope: { project: projectId }, payload: {} });
  expect(await compose()).toMatchObject({ status: "rejected", error: { code: "scheme_map_required" } });
  expect(createUnitOfWork(w.db, () => null).run(tx => saveProjectMap(tx, {
    projectId, runId: added.introductionRunId, bindingId, commit: HEAD, now: 1,
    map: { overview: "О проекте", howTo: { build: null, run: null, install: null, check: null },
      external: [], unread: [], parts: [{ key: "docs", title: "Документы", purpose: "Документирует", paths: ["README.md"], mainFiles: [], dependsOn: [], tests: [] }] },
  })).ok).toBe(true);
  const intro = await w.reread(projectId, bindingId, true);
  expect(intro).toMatchObject({ status: "ok", introductionRunId: expect.any(String) });
  expect(readIntroductionOptions(w.db, intro.introductionRunId)).toMatchObject({ scheme: true, map: true });
  expect(await compose()).toMatchObject({ status: "rejected", error: { code: "scheme_already_running" } });
  w.db.run("UPDATE pipeline_run SET state='stopped' WHERE campaign_id=?", [intro.introductionRunId]);
  const first = await compose();
  expect(first, JSON.stringify(first.error)).toMatchObject({ status: "ok", entity_refs: [{ type: "pipeline_run", id: expect.any(String) }] });
  expect(await w.t.signed("change.create", { scope: { campaign: first.entity_refs[0].id }, payload: { text: "Изменить код" } }))
    .toMatchObject({ status: "rejected", error: { code: "run_state_conflict" } });
  expect(await compose()).toMatchObject({ status: "rejected", error: { code: "scheme_already_running" } });
  expect(await w.reread(projectId, bindingId, true)).toMatchObject({ status: "rejected", error: { code: "scheme_already_running" } });
  expect(w.db.all("SELECT pipeline_id,stage_key,state FROM pipeline_run WHERE pipeline_id = 'project-scheme'"))
    .toEqual([{ pipeline_id: "project-scheme", stage_key: "scheme-compose", state: "running" }]);
  await vi.waitFor(async () => {
    await w.tick();
    expect(w.db.all(`SELECT profile.role_id AS role,c.kind,c.round,attempt.execution_state
      FROM pipeline_card c JOIN pipeline_run r ON r.campaign_id=c.campaign_id
      JOIN task t ON t.id=c.task_id JOIN assignment a ON a.id=t.current_assignment_id
      JOIN agent_profile_revision_source profile ON profile.revision_id=a.profile_revision_id
      JOIN execution_attempt attempt ON attempt.id=t.current_attempt_id
      WHERE r.pipeline_id='project-scheme'`)).toEqual([{ role: "imperium-architect", kind: "work", round: 1, execution_state: "dispatching" }]);
  });
});
