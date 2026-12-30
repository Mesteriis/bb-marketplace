import { afterEach, describe, expect, it, vi } from "vitest";
import { composeApplication } from "../src/composition/application.ts";
import { addOwnerWish, ideaTextOrigin } from "../src/core/application/chat-idea.ts";
import { contractTransitions } from "../src/composition/planning.ts";
import { pipelineRunsPort } from "../src/core/orchestration/pipeline/run-port.ts";
import type { IntroductionStart } from "../src/core/application/ops/project-introduce.ts";
import { composeProjects } from "../src/composition/projects.ts";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import { estimateTokens } from "../src/core/domain/introduction.ts";
import { collectRepoFacts } from "../src/adapters/bb/projects-repo-facts-host.ts";
import { readInventory, type InventoryAnswer } from "../src/adapters/bb/project-inventory.ts";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { saveVersion } from "../src/core/orchestration/pipeline/store.ts";
import { createOpsKit, OPEN_LAYERS } from "./support/ops-kit.ts";
import { bbOfSource, createSandbox } from "./support/p3c-repo-facts.ts";
import { anchored, facts, fakeSource, HEAD, NODE } from "./support/projects-kit.ts";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function world(inventory: InventoryAnswer = { ok: true, value: {
  commit: HEAD, dirty: false, files: [{ path: "README.md", kind: "text", bytes: 12, lines: 1 }],
} }, introductionStart?: IntroductionStart, repository?: string) {
  const base = createOpsKit();
  cleanup.push(base.close);
  const seed = developmentPipeline((family) => ({ provider_id: "claude-code", model_id: `claude-${family}-5-6` }));
  const seeded = base.uow.run((tx) => saveVersion(tx, { ...seed, base_version: 0 }, { actor: "seed", now: 1 }));
  if (!seeded.ok || !seeded.value?.ok) throw new Error("pipeline");
  let id = 0;
  const composed = composeApplication({
    uow: base.uow, originNodeId: NODE, now: () => base.clock.now,
    newId: () => `01930000-0000-7000-a000-${String(++id).padStart(12, "0")}`, reportPersistFailure: () => undefined,
    boundary: base.subjects.boundary, ownerProof: base.subjects.ownerProof,
    loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary", profileId: "p" }) }),
    ownerConfigured: () => true, ownerProofEnabled: true,
  });
  const bb = bbOfSource(fakeSource((request) => request.anchorCommit === undefined
    ? facts({ bbProjectId: request.bbProjectId, ...(!inventory.ok && inventory.code === "no_commits" ? { headCommit: undefined } : {}) }) : anchored({ headCommit: HEAD, bbProjectId: request.bbProjectId })), NODE);
  const client = bb.hosts.experimental_client;
  const read = vi.fn(async () => repository === undefined ? inventory : readInventory({ path: repository }, new AbortController().signal));
  bb.hosts.experimental_client = ((options: Parameters<typeof client>[0]) => {
    const transport = client(options);
    return { ...transport, call: async (method: string, ...args: unknown[]) => {
      if (method === "readProjectInventory") return read();
      if (repository !== undefined && method === "collectRepoFacts") {
        return collectRepoFacts({ ...(args[0] as object), path: repository });
      }
      return Reflect.apply(transport.call, transport, [method, ...args]);
    } };
  }) as typeof client;
  const projects = composeProjects({
    registerOperation: composed.registerOperation, nodeId: NODE, uow: base.uow, application: composed.application, boundary: base.subjects.boundary, bb, introductionStart,
  });
  composed.ready();
  const command = (wishes: string[], map = false, review = false) => ({
    command_id: "01930000-0000-7000-b000-000000000001", name: "project.introduce", scope: {},
    payload: { binding: { new_project_name: "oko", node_id: NODE, bb_project_id: "bb-web" }, wishes, map, review },
    expected_rev: 0, issued_at: 1, correlation_id: "intro",
  });
  const send = (raw: Omit<ReturnType<typeof command>, "payload" | "expected_rev"> & { payload: unknown; expected_rev?: number }) =>
    projects.introduce(raw, base.subjects.rpc(base.subjects.proof(raw)));
  const st = base.st.port;
  const counts = () => [
    st.get("SELECT count(*) AS n FROM project"),
    st.get("SELECT count(*) AS n FROM project_binding"),
    st.get("SELECT count(*) AS n FROM campaign"),
  ];
  return { command, send, st, counts, read, base, projects };
}

describe("project.introduce", () => {
  it("привязка и две дословные записи владельца в одной команде, повтор без записей и пусков", async () => {
    const w = world();
    const cmd = w.command(["Восстановить oko.local.\n\n Управлять Zyxel \n"]);
    const first = await w.send(cmd);
    expect(first).toMatchObject({ status: "ok", introductionRunId: null });
    expect(first.wishRunIds).toHaveLength(2);
    expect(await w.send(cmd)).toEqual(first);
    expect(w.read).not.toHaveBeenCalled();
    expect(w.counts()).toEqual([{ n: 1 }, { n: 1 }, { n: 2 }]);
    expect(w.st.all("SELECT goal, pipeline_run.state, started_at FROM campaign JOIN pipeline_run ON campaign.id = pipeline_run.campaign_id ORDER BY campaign.id")).toEqual([
      { goal: "Восстановить oko.local.", state: "backlog", started_at: null },
      { goal: "Управлять Zyxel", state: "backlog", started_at: null },
    ]);
    expect(first.wishRunIds?.map((id) => ideaTextOrigin(w.st, id))).toEqual(["owner", "owner"]);
    expect(w.st.all("SELECT kind FROM outbox")).toEqual([]);
  });

  it("сохранённый список пополняется добавленным проектом, без списка и при отказе ничего не пишется", async () => {
    const key = "SELECT value FROM meta WHERE key = 'launch.allowed_projects'";
    const free = world();
    expect((await free.send(free.command([]))).status).toBe("ok");
    expect(free.st.get(key)).toBeUndefined();
    const w = world();
    w.st.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('launch.allowed_projects', '[\"bb-other\"]', 1, 1, 'owner')");
    expect((await w.send(w.command(Array.from({ length: 51 }, () => "много")))).status).toBe("rejected");
    expect(w.st.get(key)).toEqual({ value: '["bb-other"]' });
    expect((await w.send({ ...w.command(["Одно"]), command_id: "01930000-0000-7000-b000-000000000002" })).status).toBe("ok");
    expect(w.st.get(key)).toEqual({ value: '["bb-other","bb-web"]' });
  });

  it("название до 200 знаков, цель целиком", async () => {
    const w = world();
    const title = "я".repeat(200);
    expect(await w.send(w.command([title + " конец"]))).toMatchObject({ status: "ok" });
    expect(w.st.get("SELECT title, goal FROM campaign")).toEqual({ title, goal: "я".repeat(200) + " конец" });
  });

  it.each([
    [Array.from({ length: 51 }, () => "Текст"), "invalid_payload"],
    [["Короткая", "я".repeat(16001)], "text_too_large"],
  ] as const)("не записывает ничего при превышении предела", async (wishes, code) => {
    const w = world();
    expect(await w.send(w.command([...wishes]))).toMatchObject({ error: { code } });
    expect(w.counts()).toEqual([{ n: 0 }, { n: 0 }, { n: 0 }]);
    expect(w.read).not.toHaveBeenCalled();
  });

  it("репозиторий без коммитов: отказ до привязки", async () => {
    const w = world({ ok: false, code: "no_commits" });
    expect(await w.send(w.command(["Пожелание"]))).toMatchObject({ error: { code: "no_commits" } });
    expect(w.counts()).toEqual([{ n: 0 }, { n: 0 }, { n: 0 }]);
  });

  it.each([[true, false], [false, true], [true, true]])("без порта пуска (%s, %s) записей нет", async (map, review) => {
    const w = world();
    expect(await w.send(w.command(["Пожелание"], map, review))).toMatchObject({ error: { code: "introduction_unavailable", retryable: true } });
    expect(w.counts()).toEqual([{ n: 0 }, { n: 0 }, { n: 0 }]);
    expect(w.st.all("SELECT command_id FROM command_log")).toEqual([]);
  });

  it("повторное знакомство использует уже привязанный проект, вторая привязка не создаётся", async () => {
    const w = world();
    expect(await w.send(w.command([]))).toMatchObject({ status: "ok", wishRunIds: [], introductionRunId: null });
    const project = w.st.get<{ id: string }>("SELECT id FROM project")!;
    expect(await w.send({
      command_id: "01930000-0000-7000-b000-000000000002", name: "project.introduce", scope: { project: project.id },
      payload: { project_id: project.id, wishes: ["Проверить заново"], map: false, review: false },
      issued_at: 1, correlation_id: "intro",
    })).toMatchObject({ status: "ok", introductionRunId: null });
    expect(w.counts()).toEqual([{ n: 1 }, { n: 1 }, { n: 1 }]);
    expect(w.st.get("SELECT goal FROM campaign")).toEqual({ goal: "Проверить заново" });
  });

  it("порт пуска один раз получает закреплённый инвентарь", async () => {
    const start = vi.fn<IntroductionStart["start"]>((tx, input) => addOwnerWish(tx, {
      nodeId: input.nodeId, newId: input.newId, runs: pipelineRunsPort, contract: contractTransitions,
    }, { projectId: input.projectId, owner: input.owner, now: input.now, text: "Запись тестового порта" }));
    const w = world(undefined, { start });
    const cmd = w.command(["Пожелание"], false, true);
    const result = await w.send(cmd);
    expect(result).toMatchObject({ status: "ok", introductionRunId: "01930000-0000-7000-a000-000000000009",
      wishRunIds: ["01930000-0000-7000-a000-000000000004"] });
    expect(await w.send(cmd)).toEqual(result);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]?.[1]).toMatchObject({
      bbProjectId: "bb-web", nodeId: NODE, map: false, review: true, inventory: {
        commit: HEAD, dirty: false, files: [{ path: "README.md", kind: "text", bytes: 12, lines: 1 }],
      },
    });
  });

  it("сбой порта пуска откатывает пожелания и привязку", async () => {
    const start = vi.fn(() => { throw new Error("сбой порта"); });
    const w = world(undefined, { start });
    expect(await w.send(w.command(["Пожелание"], true))).toMatchObject({ status: "rejected", error: { code: "internal_error" } });
    expect(start).toHaveBeenCalledTimes(1);
    expect(w.counts()).toEqual([{ n: 0 }, { n: 0 }, { n: 0 }]);
  });

  it("оценка сообщает панели только объём и состояние рабочей папки", async () => {
    const w = world();
    expect(await w.projects.inventory("bb-web", { map: true, review: true })).toEqual({
      ok: true, dirty: false, files: 1, lines: 1, tokens: 9,
    });
    expect(w.counts()).toEqual([{ n: 0 }, { n: 0 }, { n: 0 }]);
  });

  it("простая привязка проходит даже когда опись сообщила бы о превышении предела", async () => {
    const w = world({ ok: false, code: "too_many_files" });
    expect(await w.send(w.command([]))).toMatchObject({ status: "ok", wishRunIds: [], introductionRunId: null });
    expect(w.read).not.toHaveBeenCalled();
    expect(w.counts()).toEqual([{ n: 1 }, { n: 1 }, { n: 0 }]);
  });

  it("пустое дерево отклоняется без чтения описи", async () => {
    const sandbox = createSandbox();
    cleanup.push(sandbox.close);
    const path = await sandbox.repo("empty-tree");
    await sandbox.git(path, "commit", "--allow-empty", "-qm", "empty");
    const w = world(undefined, undefined, path);
    expect(await w.send(w.command([]))).toMatchObject({ status: "rejected", error: { code: "no_commits" } });
    expect(w.read).not.toHaveBeenCalled();
    expect(w.counts()).toEqual([{ n: 0 }, { n: 0 }, { n: 0 }]);
  });

  it("репозиторий с 50 000 файлов привязывается без описи", async () => {
    const sandbox = createSandbox();
    cleanup.push(sandbox.close);
    const path = await sandbox.repo("large");
    const blob = await sandbox.run(path, ["hash-object", "-w", "--stdin"], {}, "file\n");
    expect(blob.code).toBe(0);
    const tree = await sandbox.run(path, ["mktree", "-z"], {},
      Array.from({ length: 50_000 }, (_, i) => `100644 blob ${blob.stdout.trim()}\tfile-${i}.txt\0`).join(""));
    expect(tree.code).toBe(0);
    const commit = await sandbox.git(path, "commit-tree", tree.stdout.trim(), "-m", "large");
    await sandbox.git(path, "update-ref", "refs/heads/main", commit);
    const w = world(undefined, undefined, path);
    expect(await w.send(w.command([]))).toMatchObject({ status: "ok", introductionRunId: null });
    expect(w.read).not.toHaveBeenCalled();
    expect(w.st.get("SELECT base_commit FROM project_binding")).toEqual({ base_commit: commit });
  });

  it.each(["project.bind", "project.introduce", "binding_id"])("служебные «Идеи» нельзя выбрать через %s", async (route) => {
    const w = world();
    expect(await w.send(w.command([]))).toMatchObject({ status: "ok" });
    const old = w.st.get<{ project_id: string; id: string }>("SELECT id, project_id FROM project_binding")!;
    expect(w.base.uow.run((tx) => {
      tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, '{}', 0, 0, 'test')", [`ideas-project:${NODE}:bb-web`]);
      tx.run(`INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, base_commit, repo_identity_hash, created_at, updated_at, created_by)
        SELECT 'old-clone', project_id, node_id, 'bb-other', 'active', base_commit, repo_identity_hash, 0, 0, 'test'
        FROM project_binding WHERE id = ?`, [old.id]);
    }).ok).toBe(true);
    const binding = { project_id: old.project_id, node_id: NODE, bb_project_id: "bb-new" };
    const cmd = {
      ...w.command([]), command_id: "01930000-0000-7000-b000-000000000002", name: route === "project.bind" ? route : "project.introduce",
      scope: { project: old.project_id }, expected_rev: route === "binding_id" ? undefined : 1,
      payload: route === "project.bind" ? binding : {
        ...(route === "binding_id" ? { project_id: old.project_id, binding_id: "old-clone" } : { binding }),
        wishes: ["Пожелание"], map: false, review: false,
      },
    };
    const result = route === "project.bind" ? await w.projects.bind(cmd, w.base.subjects.rpc(w.base.subjects.proof(cmd))) : await w.send(cmd);
    expect(result).toMatchObject({ status: "rejected", error: { code: route === "binding_id" ? "project_not_bound" : "project_not_found" } });
    expect(w.counts()).toEqual([{ n: 1 }, { n: 2 }, { n: 0 }]);
  });

  it("пуск и запись из инструмента запрещены", async () => {
    const w = world();
    expect(await w.projects.introduce(w.command([]), w.base.subjects.tool("thr-1"))).toMatchObject({ status: "rejected" });
    expect(w.read).not.toHaveBeenCalled();
    expect(w.counts()).toEqual([{ n: 0 }, { n: 0 }, { n: 0 }]);
  });
});

describe("инвентарь", () => {
  it("пустой Git и пустое дерево одинаково отклоняются", async () => {
    const sandbox = createSandbox();
    cleanup.push(sandbox.close);
    const path = await sandbox.repo("empty");
    const controller = new AbortController();
    expect(await readInventory({ path }, controller.signal)).toEqual({ ok: false, code: "no_commits" });
    await sandbox.git(path, "commit", "--allow-empty", "-qm", "empty");
    expect(await readInventory({ path }, controller.signal)).toEqual({ ok: false, code: "no_commits" });
  });

  it("файлы только из коммита, грязная копия, символическая ссылка наружу", async () => {
    const sandbox = createSandbox();
    cleanup.push(sandbox.close);
    const path = await sandbox.repo("oko");
    sandbox.write(sandbox.path("oko", "пробел и\nстрока.txt"), "a\nb");
    sandbox.write(sandbox.path("oko", "binary"), "a\0b");
    sandbox.link("/outside", sandbox.path("oko", "link"));
    await sandbox.git(path, "add", "-A");
    await sandbox.git(path, "commit", "-qm", "files");
    const commit = await sandbox.git(path, "rev-parse", "HEAD");
    sandbox.write(sandbox.path("oko", "пробел и\nстрока.txt"), "another\nline\n");
    sandbox.write(sandbox.path("oko", "extra"), "untracked");
    expect(await readInventory({ path }, new AbortController().signal)).toEqual({
      ok: true, value: { commit, dirty: true, files: [
        { path: "binary", lines: 0, bytes: 3, kind: "binary" },
        { path: "link", lines: 0, bytes: 8, kind: "symlink" },
        { path: "пробел и\nстрока.txt", lines: 2, bytes: 3, kind: "text" },
      ] },
    });
  });

  it("индекс показывает изменение ссылки на подмодуль, его рабочая папка не нужна", async () => {
    const sandbox = createSandbox();
    cleanup.push(sandbox.close);
    const path = await sandbox.repo("oko");
    const root = await sandbox.commit(path, "first");
    await sandbox.git(path, "update-index", "--add", "--cacheinfo", `160000,${root},module`);
    await sandbox.git(path, "commit", "-qm", "module");
    const tip = await sandbox.git(path, "rev-parse", "HEAD");
    await sandbox.git(path, "update-index", "--add", "--cacheinfo", `160000,${tip},module`);
    expect(await readInventory({ path, commit: tip }, new AbortController().signal)).toMatchObject({
      ok: true, value: { dirty: true, files: [
        { path: "f1.txt", bytes: 6, lines: 1, kind: "text" },
        { path: "module", bytes: 0, lines: 0, kind: "submodule" },
      ] },
    });
  });

  it("оценка расхода пропускает двоичные файлы и учитывает независимые режимы", () => {
    const files = [{ path: "a", lines: 10, bytes: 400, kind: "text" }, { path: "b", lines: 0, bytes: 900, kind: "binary" }] as const;
    expect(estimateTokens(files, { map: true, review: false })).toBe(100);
    expect(estimateTokens(files, { map: false, review: true })).toBe(200);
    expect(estimateTokens(files, { map: true, review: true })).toBe(300);
    expect(estimateTokens(files, { map: false, review: false })).toBe(0);
    expect(estimateTokens(files.slice(1), { map: true, review: true })).toBeNull();
  });
});
