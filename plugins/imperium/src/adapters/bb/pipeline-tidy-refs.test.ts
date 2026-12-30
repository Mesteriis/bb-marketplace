import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { mkdirSync } from "node:fs";
import { expect, it, vi } from "vitest";
import entry from "../../../host.ts";
import { createSandbox } from "../../../tests/support/p3c-repo-facts.ts";
import { createTestStorage } from "../../../tests/support/sqlite-port.ts";
import { seedTidy } from "../../../tests/support/tidy-fixtures.ts";
import { runMigrations } from "../../core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { createUnitOfWork } from "../../core/storage/unit-of-work.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { tidyRefs } from "./pipeline-tidy-refs.ts";
import { projectMachine } from "./pipeline-ticks.ts";
import { rememberEnvironment } from "../../core/orchestration/pipeline/thread-environment.ts";

it("после перезапуска убирает только учтённые ветки, а решение оставить заявку веткой сохраняет", async () => {
  const s = createSandbox();
  const storage = createTestStorage();
  try {
    const repo = await s.repo("project");
    const tip = await s.commit(repo, "принятый итог");
    const exists = async (name: string) => (await s.run(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${name}`])).code;
    for (const name of ["imperium/kept", "imperium/merged", "card-kept", "card-merged", "card-merged-foreign"]) {
      await s.git(repo, "branch", name);
    }
    mkdirSync(s.path("home"));
    vi.stubEnv("HOME", s.path("home"));
    vi.stubEnv("XDG_CONFIG_HOME", s.path("home", "config"));
    const host = experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: s.path(), tempDir: s.path() } });
    expect(runMigrations({ holdBreaking: false, port: storage.port, host: storage.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
    storage.port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('binding', 'p', 'n', 'bb-p', 'active', 1, 1, 'seed')");
    for (const [id, result] of [["kept", "branch_kept"], ["merged", "merged"]] as const) {
      seedTidy(storage, id, "done", id);
      storage.port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES (?, 'p', 'Заявка', 'completed', 1, 1, 'seed')", [id]);
      storage.port.run("UPDATE pipeline_run SET branch = ?, result = ?, result_head = ? WHERE campaign_id = ?", [`imperium/${id}`, result, tip, id]);
      storage.port.run("UPDATE pipeline_card SET head_commit = ?, head_branch = ? WHERE campaign_id = ?", [tip, `card-${id}`, id]);
    }
    let enabled = false;
    let drop = true;
    const call = vi.fn(async (method: string, input: { branch?: string }) => {
      if (method === "collectRepoFacts") return { ok: true, headCommit: tip };
      const answer = await host.experimental_call(method as "tidyRequestRef", input as never);
      if (drop) { drop = false; throw new Error("потерян ответ после записи"); }
      return answer;
    });
    const bb = {
      sdk: { projects: {
        get: async () => ({ sources: [{ type: "local_path", hostId: "h", path: repo }] }),
        branches: async () => ({ defaultBranch: "main" }),
      } },
      hosts: { experimental_client: () => ({ call }) },
    } as unknown as TransportsContext["bb"];
    const pass = (now: number) => tidyRefs({
      bb, nodeId: "n", uow: createUnitOfWork(storage.port, () => null), now: () => now,
      enabled: async () => enabled, signal: new AbortController().signal,
      machine: (project, bbProject) => projectMachine(bb, () => bbProject)(project),
    });
    await pass(10);
    expect(call.mock.calls).toEqual([]);
    enabled = true;
    await pass(60_000);
    expect(await exists("card-kept")).toBe(1);
    await s.git(repo, "branch", "card-kept", tip);
    await pass(61_000);
    expect(call.mock.calls.filter(([method]) => method === "tidyRequestRef")).toHaveLength(3);
    await pass(660_000);
    expect(call.mock.calls.filter(([method, input]) => method === "tidyRequestRef" && input.branch === "card-kept")).toHaveLength(2);
    expect(await exists("card-kept")).toBe(0);
    expect(await exists("imperium/merged")).toBe(1);
    expect(await exists("card-merged")).toBe(1);
    expect(await exists("card-merged-foreign")).toBe(0);
    expect(await exists("imperium/kept")).toBe(0);
  } finally {
    vi.unstubAllEnvs();
    storage.close();
    s.close();
  }
});

it.each([false, true])("ветки архивных попыток, несколько источников: %s", async (manySources) => {
  const s = createSandbox();
  const storage = createTestStorage();
  try {
    const repo = await s.repo("project");
    const base = await s.commit(repo, "основа");
    await s.git(repo, "branch", "imperium/run");
    const own = s.path("review-copy");
    await s.git(repo, "worktree", "add", "-qb", "review-open", own);
    for (const name of ["review", "test", "feature/old-thread-previous", "feature/thread-alike-extra", "wrong-holder", "unmerged"]) {
      await s.git(repo, "branch", name);
    }
    const extra = s.path("unmerged-copy");
    await s.git(repo, "worktree", "add", "-q", extra, "unmerged");
    const unmerged = await s.commit(extra, "работа проверяющего");
    await s.git(repo, "worktree", "remove", extra);
    const later = await s.commit(repo, "основная после приёмки");
    for (const name of ["review-accepted", "review-lagged", "zz-1", "zz-2", "zz-3", "zz-4"]) await s.git(repo, "branch", name);
    mkdirSync(s.path("home"));
    vi.stubEnv("HOME", s.path("home"));
    vi.stubEnv("XDG_CONFIG_HOME", s.path("home", "config"));
    const host = experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: s.path(), tempDir: s.path() } });
    expect(runMigrations({ holdBreaking: false, port: storage.port, host: storage.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
    storage.port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('binding', 'p', 'n', 'bb-p', 'active', 1, 1, 'seed')");
    seedTidy(storage, "run", "stopped", "author");
    storage.port.run("UPDATE pipeline_run SET branch = 'imperium/run' WHERE campaign_id = 'run'");
    storage.port.run("UPDATE execution_attempt SET thread_id = 'thread-previous' WHERE id = 'run-author'");
    storage.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, thread_node_id, thread_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('new', 'run-author', 'next', 2, 'n', 'n', 'thread-current', 1, 2, 'finished', 1, 1, 'seed')");
    for (const name of ["review", "test", "review-open", "review-lagged", "thread-alike", "wrong-holder", "unmerged", "zz-1", "zz-2", "zz-3", "zz-4"]) {
      seedTidy(storage, "run", "stopped", name, "n", "verify", "run-author");
    }
    seedTidy(storage, "merged", "done", "review-accepted", "n", "verify");
    storage.port.run("UPDATE pipeline_run SET branch = 'imperium/merged', result = 'merged', result_head = ? WHERE campaign_id = 'merged'", [base]);
    const uow = createUnitOfWork(storage.port, () => null);
    expect(uow.run((tx) => rememberEnvironment(tx, "test", "env-test", 1)).ok).toBe(true);
    const env = (id: string, branchName: string, heldBy: string | null, status = "destroyed") => ({
      id, branchName, heldBy, status, projectId: "bb-p", hostId: "h", managed: true, isWorktree: true, workspaceProvisionType: "managed-worktree",
    });
    const listed = new Map([
      ["thread:review", env("env-review", "review", "thread:review")],
      ["thread:thread-previous", env("env-previous", "feature/old-thread-previous", "thread:thread-previous")],
      ["thread:thread-alike", env("env-alike", "feature/thread-alike-extra", "thread:thread-alike")],
      ["thread:wrong-holder", env("env-foreign", "wrong-holder", "thread:foreign")],
      ["thread:review-open", env("env-open", "review-open", "thread:review-open")],
      ["thread:review-lagged", env("env-lagged", "review-lagged", "thread:review-lagged", "ready")],
      ["thread:review-accepted", env("env-accepted", "review-accepted", "thread:review-accepted")],
    ]);
    for (const name of ["zz-1", "zz-2", "zz-3", "zz-4"]) {
      await s.git(repo, "branch", "-f", name, base);
      listed.set(`thread:${name}`, env(`env-${name}`, name, `thread:${name}`));
    }
    await s.git(repo, "branch", "-f", "review-lagged", base);
    const call = vi.fn(async (method: string, input: object) => method === "collectRepoFacts"
      ? { ok: true, headCommit: base }
      : host.experimental_call(method as "tidyRequestRef", input as never));
    const bb = {
      pluginId: "imperium",
      sdk: { threads: {
        get: async ({ threadId }: { threadId: string }) => ({
          id: threadId, projectId: "bb-p", originPluginId: "imperium", environmentId: threadId === "unmerged" ? "env-unmerged" : null,
        }),
      }, projects: {
        get: async () => ({ sources: [{ type: "local_path", hostId: "h", path: repo },
          ...(manySources ? [{ type: "local_path", hostId: "h", path: s.path("other") }] : [])] }),
        branches: async () => ({ defaultBranch: "main" }),
      }, environments: {
        get: async ({ environmentId }: { environmentId: string }) => environmentId === "env-test"
          ? env("env-test", "test", null) : env("env-unmerged", "unmerged", null),
        list: async ({ heldBy, status }: { heldBy: string; status: string }) => {
          const row = listed.get(heldBy);
          return row?.status === status ? [row] : [];
        },
      } },
      hosts: { experimental_client: () => ({ call }) },
    } as unknown as TransportsContext["bb"];
    const pass = (now: number) => tidyRefs({
      bb, nodeId: "n", uow: createUnitOfWork(storage.port, () => null), now: () => now,
      enabled: async () => true, signal: new AbortController().signal,
      machine: (project, bbProject) => projectMachine(bb, () => bbProject)(project),
    });
    const exists = async (name: string) => (await s.run(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${name}`])).code;
    await pass(60_000);
    expect(await Promise.all(["review", "test", "feature/old-thread-previous", "review-accepted", "zz-1"].map(exists))).toEqual([1, 1, 1, 1, 1]);
    expect(await Promise.all(["review-open", "review-lagged", "feature/thread-alike-extra", "wrong-holder", "unmerged", "zz-2", "zz-3", "zz-4"].map(exists)))
      .toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(storage.port.get("SELECT value FROM meta WHERE key = 'pipeline:tidy-refs:attempt:run-thread-alike'")).toEqual({ value: "done" });
    await pass(119_999);
    expect(await exists("zz-2")).toBe(0);
    await pass(120_000);
    expect(await Promise.all(["zz-2", "zz-3", "zz-4"].map(exists))).toEqual([1, 1, 1]);
    expect(await s.git(repo, "rev-parse", "unmerged")).toBe(unmerged);
    expect(call.mock.calls.map(([method, input]) => [method, input]))
      .toContainEqual(["tidyAttemptHead", { repository: repo, request: "run", branch: "unmerged" }]);
    expect(await s.git(repo, "rev-parse", `refs/imperium/kept/${base}`)).toBe(base);
    await s.git(repo, "worktree", "remove", own);
    await s.git(repo, "branch", "-f", "review-open", later);
    listed.set("thread:review-lagged", env("env-lagged", "review-lagged", "thread:review-lagged"));
    await pass(660_000);
    expect(await exists("review-lagged")).toBe(1);
    expect(await s.git(repo, "rev-parse", "review-open")).toBe(later);
  } finally {
    vi.unstubAllEnvs();
    storage.close();
    s.close();
  }
});

it.each([
  ["в выбранном клоне", false, [0, 1]],
  ["после потери привязки", true, [0, 0]],
] as const)("уборка ветки карточки знакомства с одинаковым коммитом: %s", async (_label, lost, remaining) => {
  const box = createSandbox();
  const storage = createTestStorage();
  const host = experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: box.root, tempDir: box.root } });
  vi.stubEnv("HOME", box.root);
  vi.stubEnv("XDG_CONFIG_HOME", box.root);
  try {
    const a = await box.repo("a");
    const tip = await box.commit(a, "Начало");
    await box.git(a, "branch", "card-known", tip);
    await box.git(a, "branch", "imperium/intro", tip);
    const b = box.path("b");
    await box.git(box.root, "clone", "--no-hardlinks", a, b);
    await box.git(b, "branch", "card-known", tip);
    await box.git(b, "branch", "imperium/intro", tip);
    expect(runMigrations({ holdBreaking: false, port: storage.port, host: storage.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
    seedTidy(storage, "intro", "done", "known");
    storage.port.run("UPDATE pipeline_run SET pipeline_id='existing-project', branch='imperium/intro', result='branch_kept' WHERE campaign_id='intro'");
    if (lost) storage.port.run(`UPDATE pipeline_run SET state='stopped',wait_reason='introduction_binding_lost',
      wait_params_json='{}',wait_since=10 WHERE campaign_id='intro'`);
    storage.port.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('intro','p','Знакомство','completed',1,1,'seed')");
    storage.port.run("UPDATE pipeline_card SET head_commit=?,head_branch='card-known' WHERE campaign_id='intro'", [tip]);
    storage.port.run(`INSERT INTO project_binding(id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by)
      VALUES ('a','p','n','bb-a','active',1,1,'seed'),('b','p','n','bb-b','active',2,2,'seed')`);
    storage.port.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('pipeline:introduction:intro',?,1,1,'seed')",
      [JSON.stringify({ commit: tip, bindingId: "b", map: true, review: false })]);
    const call = vi.fn(async (method: string, input: unknown) =>
      host.experimental_call(method as "tidyRequestRef", input as never));
    const bb = {
      sdk: { projects: { branches: async () => ({ defaultBranch: "main" }) } },
      hosts: { experimental_client: () => ({ call }) },
    } as unknown as TransportsContext["bb"];
    await tidyRefs({
      bb, nodeId: "n", uow: createUnitOfWork(storage.port, () => null), now: () => 61_000,
      enabled: async () => true, signal: new AbortController().signal,
      machine: async (_project, bbProject) => ({ hostId: "h", repository: bbProject === "bb-b" ? b : a, head: tip }),
    });
    expect(call.mock.calls.map(([method, input]) => [method, (input as { repository: string }).repository]))
      .toEqual(lost ? [] : [["tidyRequestRef", b]]);
    const exists = async (clone: string) => (await box.run(clone, ["show-ref", "--verify", "--quiet", "refs/heads/card-known"])).code;
    expect([await exists(a), await exists(b)]).toEqual(remaining);
  } finally {
    await host.experimental_dispose();
    vi.unstubAllEnvs();
    storage.close();
    box.close();
  }
});
