import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { mkdirSync, readdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import entry from "../host.ts";
import { pipelineRunsPort } from "../src/core/orchestration/pipeline/run-port.ts";
import { patchRun, setRunState } from "../src/core/orchestration/pipeline/store.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { createSandbox } from "./support/p3c-repo-facts.ts";
import { booted, seed, unloadWorlds } from "./support/root-world.ts";

const roots: ReturnType<typeof createSandbox>[] = [];
afterEach(async () => {
  await unloadWorlds();
  for (const root of roots.splice(0)) root.close();
  vi.unstubAllEnvs();
});
afterAll(disposeStorageHosts);

async function fixture(special = true, resultFile = "RESULT.md") {
  const box = createSandbox();
  roots.push(box);
  vi.stubEnv("HOME", box.root);
  vi.stubEnv("XDG_CONFIG_HOME", box.root);
  const repo = await box.repo("Идеи");
  const base = await box.commit(repo, "Начало");
  const work = box.path("ветка");
  await box.git(repo, "worktree", "add", "-qb", "imperium/c1", work, base);
  const docs = "docs/imperium/c1";
  mkdirSync(join(work, docs), { recursive: true });
  box.write(join(work, docs, "brief.md"), "Кандидат: B\nИсточник: /предложено/агентом\nОтклонено: A — нет офлайн-режима\n\nТолько офлайн.\n");
  box.write(join(work, docs, "compare.md"), "Сравнены A и B.\n");
  box.write(join(work, docs, "trial.md"), "Проба B: офлайн работает.\n");
  box.write(join(work, docs, resultFile), "# Обсуждение\n");
  await box.git(work, "add", ".");
  await box.git(work, "commit", "-qm", "Выводы");
  const head = await box.git(work, "rev-parse", "HEAD");
  await box.git(repo, "worktree", "remove", work);

  const harness = experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: box.root, tempDir: box.root } });
  const projects = [{ id: "bbp1", name: "Идеи", sources: [{ id: "src", type: "local_path", hostId: "h1", path: repo, isDefault: true }] }];
  let lost = false;
  let loseResult = false;
  let afterCheck: (() => void) | undefined;
  let afterStage: (() => void) | undefined;
  let losePublish = false;
  let loseStage = false;
  const create = vi.fn(async ({ name, source }: { name: string; source: { type: string; hostId: string; path: string } }) => {
    const made = { id: "bb-product", name, sources: [{ ...source, id: "product", isDefault: true }] };
    projects.push(made);
    if (lost) {
      lost = false;
      throw new Error("ответ потерян");
    }
    return made;
  });
  const t = await booted(undefined, undefined, undefined, {
    hosts: { experimental_client: () => ({ call: async (method: string, input: unknown) => {
      const response = await harness.experimental_call(method as never, input as never);
      if (method === "prepareProductRepository") {
        const { phase } = input as { phase: string };
        if (phase === "check") afterCheck?.();
        if (phase === "stage") afterStage?.();
        if (phase === "stage" && loseStage) {
          loseStage = false;
          throw new Error("ответ после подготовки потерян");
        }
        if (phase === "publish" && losePublish) {
          losePublish = false;
          throw new Error("ответ после переименования потерян");
        }
      }
      if (method === "putRequestFile" && loseResult) {
        loseResult = false;
        throw new Error("ответ после записи потерян");
      }
      return response;
    } }) },
    projects: { list: async () => projects, get: async ({ projectId }: { projectId: string }) => projects.find((p) => p.id === projectId),
      create, branches: async () => ({ defaultBranch: "main" }) },
  });
  seed(t);
  const owner = { key: "last", title: "Решение", kind: "owner", produces: `docs/imperium/{run}/${resultFile}`, ...(special ? { decision: "new-project" } : {}) };
  const draft = (stage: object) => JSON.stringify({ stages: [stage], limits: { cards: 12, runHours: 3 } });
  expect(t.storage().uow.run((tx) => {
    const save = (id: string, name: string, body: string, seq: number) => {
      tx.run("INSERT INTO pipeline (id, name, state, head_version, seq, created_at, updated_at, created_by) VALUES (?, ?, 'active', 1, ?, 1, 1, 'seed')", [id, name, seq]);
      tx.run("INSERT INTO pipeline_version (pipeline_id, version, body_json, created_at, updated_at, created_by) VALUES (?, 1, ?, 1, 1, 'seed')", [id, body]);
    };
    save("study-copy", "Копия обсуждения", draft(owner), 21);
    if (!tx.get("SELECT 1 FROM pipeline WHERE id = 'development'")) save("development", "Разработка", draft({ ...owner, decision: undefined }), 22);
    tx.run("UPDATE campaign SET title = 'Atlas' WHERE id = 'c1'");
    const by = { actor: "owner", now: 1 };
    pipelineRunsPort.create(tx, { campaign_id: "c1", pipeline_id: "study-copy", branch: "imperium/c1" }, by);
    pipelineRunsPort.start(tx, "c1", by, null);
    patchRun(tx, "c1", { wait_reason: "result_ready", wait_params: {}, wait_since: 2, result_head: head }, by);
    setRunState(tx, "c1", "waiting_owner", by);
  }).ok).toBe(true);
  const rev = () => t.port.get<{ rev: number }>("SELECT rev FROM pipeline_run WHERE campaign_id = 'c1'")!.rev;
  const command = (choice: string, extra: object = {}, expected_rev = rev()) => {
    const { command_id, scope, payload, correlation_id } = t.envelope("pipeline.run.choose", { choice, shown_head: head, ...extra }, { scope: { campaign: "c1" } });
    return { command_id, scope, payload, correlation_id, expected_rev };
  };
  const rpc = (method: string, input: object) => t.h.rpc[method]!(input, { experimental_caller: { kind: "client" } });
  const press = (choice: string, extra?: object) => rpc("pipeline.run.choose", command(choice, extra));
  const result = () => box.git(repo, "show", `imperium/c1:${docs}/${resultFile}`);
  const chosen = () => t.port.get("SELECT state, result FROM pipeline_run WHERE campaign_id = 'c1'");
  return { box, repo, head, t, projects, create, rev, rpc, command, press, result, chosen, loseAnswer: () => { lost = true; }, loseResult: () => { loseResult = true; },
    onChecked: (action: () => void) => { afterCheck = action; },
    onStaged: (action: () => void) => { afterStage = action; },
    losePublish: () => { losePublish = true; },
    loseStage: () => { loseStage = true; },
  };
}

it("отказ записывает выбор и причины в RESULT.md и сохраняет ветку без создания продукта", async () => {
  const w = await fixture();
  expect(await w.press("decline")).toMatchObject({ status: "rejected", error: { code: "note_required" } });
  expect(await w.press("decline", { note: "Не решает задачу" })).toMatchObject({ status: "ok", result: { child_run_id: null } });
  expect(w.chosen()).toEqual({ state: "done", result: "branch_kept" });
  expect(await w.result()).toContain("Отклонено A — нет офлайн-режима");
  expect(await w.result()).toContain("Не решает задачу");
  expect(w.create).toHaveBeenCalledTimes(0);
  expect(w.t.port.all("SELECT pipeline_id FROM pipeline_run")).toEqual([{ pipeline_id: "study-copy" }]);
});

it("старая ревизия, подменённый SHA и обычная заявка отказывают до записи", async () => {
  const w = await fixture();
  expect(await w.rpc("pipeline.run.choose", w.command("own", {}, 1))).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
  expect(await w.press("own", { shown_head: "b".repeat(40) })).toMatchObject({ status: "rejected", error: { code: "result_shown_changed" } });
  expect(await w.box.git(w.repo, "rev-parse", "imperium/c1")).toBe(w.head);
  expect(w.create).toHaveBeenCalledTimes(0);
  const regular = await fixture(false);
  expect(await regular.press("own")).toMatchObject({ status: "rejected", error: { code: "choice_not_expected" } });
});

it("потерянный ответ BB, перезапуск и повтор дают один проект и одну запущенную разработку", async () => {
  const w = await fixture();
  const cmd = w.command("own", { note: "Требуется офлайн-режим" });
  w.loseAnswer();
  expect(await w.rpc("pipeline.run.choose", cmd)).toMatchObject({ status: "rejected", error: { code: "handoff_failed", params: { step: "bb_project" } } });
  await w.t.reload();
  const done = await w.rpc("pipeline.run.choose", cmd);
  expect(done).toMatchObject({ status: "ok", result: { child_run_id: expect.any(String) } });
  expect(await w.rpc("pipeline.run.choose", cmd)).toEqual(done);
  expect(w.create).toHaveBeenCalledTimes(1);
  expect(w.t.port.all("SELECT pipeline_id, state FROM pipeline_run ORDER BY pipeline_id")).toEqual([
    { pipeline_id: "development", state: "running" }, { pipeline_id: "study-copy", state: "done" },
  ]);
  const child = w.t.port.get<{ goal: string }>("SELECT goal FROM campaign c JOIN pipeline_run r ON r.campaign_id = c.id WHERE r.pipeline_id = 'development'")!;
  expect(child.goal).toContain("Только офлайн");
  expect(child.goal).toContain("c1");
  const path = w.projects[1]!.sources[0]!.path;
  expect(await w.box.git(path, "rev-list", "--count", "HEAD")).toBe("1");
  expect(await w.box.git(path, "ls-tree", "-r", "--name-only", "HEAD")).toBe("");
});

it("сохранённый список проектов пополняется подтверждённым продуктом", async () => {
  const w = await fixture();
  w.t.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('launch.allowed_projects', '[\"other\"]', 1, 1, 'owner') ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  expect(await w.press("own")).toMatchObject({ status: "ok" });
  expect(w.t.port.get("SELECT value FROM meta WHERE key = 'launch.allowed_projects'")).toEqual({ value: '["bb-product","other"]' });
});

it("готовое без интеграции оставляет инструкцию, а форк требует явно выбранный путь", async () => {
  const w = await fixture();
  expect(await w.press("fork")).toMatchObject({ status: "rejected", error: { code: "source_required" } });
  expect(await w.press("use", { source: "Пакет B" })).toMatchObject({ status: "ok", result: { child_run_id: null } });
  expect(await w.result()).toContain("Пакет B");
  expect(w.create).toHaveBeenCalledTimes(0);
});

it("форк копирует два коммита указанного владельцем репозитория без его рабочих файлов", async () => {
  const w = await fixture();
  const source = await w.box.repo("Источник");
  w.box.write(join(source, "source.txt"), "Файл из выбора");
  await w.box.commit(source, "Первый");
  w.box.write(join(source, "source.txt"), "Файл из выбора, второй коммит");
  await w.box.commit(source, "Второй");
  w.box.write(join(source, "местный.txt"), "Остаётся у владельца");
  expect(await w.press("fork", { source })).toMatchObject({ status: "ok" });
  const path = w.projects[1]!.sources[0]!.path;
  expect(await w.box.git(path, "rev-list", "--count", "HEAD")).toBe("2");
  expect(w.box.read(join(path, "source.txt"))).toBe("Файл из выбора, второй коммит");
  expect(w.box.exists(join(path, "местный.txt"))).toBe(false);
});

it("чужой пустой каталог остаётся пустым на первой попытке и на повторе", async () => {
  const w = await fixture();
  mkdirSync(w.box.path("Atlas"));
  const cmd = w.command("own");
  for (const attempt of [1, 2]) {
    expect(await w.rpc("pipeline.run.choose", cmd), `попытка ${attempt}`).toMatchObject({
      status: "rejected", error: { code: "handoff_failed", params: { step: "directory" } },
    });
  }
  expect(w.box.exists(w.box.path("Atlas", ".git"))).toBe(false);
  expect(w.create).toHaveBeenCalledTimes(0);
});

it("сетевой источник форка отвергается до резервирования, после отказа выбор можно изменить", async () => {
  const w = await fixture();
  expect(await w.press("fork", { source: "https://example.invalid/project" })).toMatchObject({
    status: "rejected", error: { code: "source_invalid", params: { reason: "not_local" } },
  });
  expect(w.box.exists(w.box.path("Atlas"))).toBe(false);
  expect(await w.press("own")).toMatchObject({ status: "ok" });
});

it.each([{ choice: "absorb", extra: { source: "Пакет B" } }, { choice: "use", extra: { source: "Пакет B", integrate: true } }])(
  "$choice создаёт чистую базу и связанную разработку с указанным источником", async ({ choice, extra }) => {
    const w = await fixture();
    expect(await w.rpc("view.run", { runId: "c1" })).toMatchObject({
      ok: true, value: { run: { waiting: { actions: ["choose", "return", "stop"] },
        projectChoice: { brief: expect.stringContaining("Только офлайн"), productPath: w.box.path("Atlas"), compare: "Сравнены A и B.\n", trial: "Проба B: офлайн работает.\n" } } },
    });
    const answer = await w.press(choice, extra) as { status: string; result: { child_run_id: string } };
    expect(answer).toMatchObject({ status: "ok", result: { child_run_id: expect.any(String) } });
    const child = answer.result.child_run_id;
    expect(await w.rpc("view.run", { runId: child })).toMatchObject({
      ok: true, value: { run: { state: "running", links: { parentRunId: "c1", childRunId: null },
        text: expect.stringContaining("Источник: Пакет B") } },
    });
    expect(await w.rpc("view.run", { runId: "c1" })).toMatchObject({
      ok: true, value: { run: { resultHead: w.head, links: { parentRunId: null, childRunId: child }, decision: { choice, note: null } } },
    });
    expect(await w.box.git(w.box.path("Atlas"), "ls-tree", "-r", "--name-only", "HEAD")).toBe("");
  },
);

it("после потери ответа Git перезапуск не добавляет второй коммит решения", async () => {
  const w = await fixture();
  const cmd = w.command("decline", { note: "Не решает задачу" });
  w.loseResult();
  expect(await w.rpc("pipeline.run.choose", cmd)).toMatchObject({ status: "rejected", error: { code: "handoff_failed", params: { step: "result" } } });
  const written = await w.box.git(w.repo, "rev-parse", "imperium/c1");
  expect(written).not.toBe(w.head);
  await w.t.reload();
  expect(await w.rpc("view.run", { runId: "c1" })).toMatchObject({
    value: { run: { resultHead: w.head, projectChoice: { brief: expect.stringContaining("Только офлайн.") } } },
  });
  expect(await w.rpc("pipeline.run.choose", cmd)).toMatchObject({ status: "ok", result: { child_run_id: null } });
  expect(await w.box.git(w.repo, "rev-parse", "imperium/c1")).toBe(written);
});

it("проверяет показанную вершину в Git до создания каталога, даже если база отстаёт", async () => {
  const w = await fixture();
  const newer = w.box.path("новая версия");
  await w.box.git(w.repo, "worktree", "add", "-q", newer, "imperium/c1");
  w.box.write(join(newer, "новое.txt"), "добавлено после показа");
  await w.box.commit(newer, "Новая версия");
  await w.box.git(w.repo, "worktree", "remove", newer);
  expect(await w.press("own")).toMatchObject({ status: "rejected", error: { code: "result_shown_changed" } });
  expect(w.box.exists(w.box.path("Atlas"))).toBe(false);
  expect(w.chosen()).toEqual({ state: "waiting_owner", result: null });
});

it("отказывает тексту разработки длиннее 16 000 знаков до регистрации продукта", async () => {
  const w = await fixture();
  const newer = w.box.path("длинная версия");
  await w.box.git(w.repo, "worktree", "add", "-q", newer, "imperium/c1");
  w.box.write(join(newer, "docs/imperium/c1/brief.md"), "я".repeat(16_001));
  const head = await w.box.commit(newer, "Длинная версия");
  await w.box.git(w.repo, "worktree", "remove", newer);
  w.t.port.run("UPDATE pipeline_run SET result_head = ? WHERE campaign_id = 'c1'", [head]);
  expect(await w.press("own", { shown_head: head })).toMatchObject({ status: "rejected", error: { code: "text_too_large", params: { max: 16000 } } });
  expect(w.box.exists(w.box.path("Atlas"))).toBe(false);
  expect(w.create).toHaveBeenCalledTimes(0);
});

it("повтор после переноса «Идей» использует записанный путь продукта", async () => {
  const w = await fixture();
  const cmd = w.command("own");
  w.loseAnswer();
  expect(await w.rpc("pipeline.run.choose", cmd)).toMatchObject({ status: "rejected", error: { code: "handoff_failed", params: { step: "bb_project" } } });
  mkdirSync(w.box.path("Перенос"));
  const moved = w.box.path("Перенос", "Идеи");
  renameSync(w.repo, moved);
  w.projects[0]!.sources[0]!.path = moved;
  await w.t.reload();
  expect(await w.rpc("pipeline.run.choose", cmd)).toMatchObject({ status: "ok" });
  expect(w.create).toHaveBeenCalledTimes(1);
  expect(w.box.exists(w.box.path("Перенос", "Atlas"))).toBe(false);
  expect(w.box.exists(w.box.path("Atlas", ".git"))).toBe(true);
});

it("замечание владельца очищается до записи решения в Git", async () => {
  const w = await fixture();
  const sample = "ghp_" + "0123456789abcdefghijklmnopqrstuvwxyz";
  expect(await w.press("decline", { note: `Нет офлайн-режима. ${sample}` })).toMatchObject({ status: "ok" });
  const result = await w.result();
  expect(result).toContain("Замечание владельца: Нет офлайн-режима. [redacted]");
  expect(result).not.toContain(sample);
});

it("остановка во время проверки места не оставляет каталога и проекта", async () => {
  const w = await fixture();
  w.onChecked(() => w.t.port.run("UPDATE pipeline_run SET state = 'stopped' WHERE campaign_id = 'c1'"));
  await w.press("own");
  expect(w.chosen()).toEqual({ state: "stopped", result: null });
  expect(w.box.exists(w.box.path("Atlas"))).toBe(false);
  expect(w.create).toHaveBeenCalledTimes(0);
  expect(await w.result()).toBe("# Обсуждение");
});

it("остановка после подготовки не переносит каталог продукта и не регистрирует проект", async () => {
  const w = await fixture();
  w.onStaged(() => w.t.port.run("UPDATE pipeline_run SET state = 'stopped' WHERE campaign_id = 'c1'"));
  await w.press("own");
  expect(w.chosen()).toEqual({ state: "stopped", result: null });
  expect(w.box.exists(w.box.path("Atlas"))).toBe(false);
  expect(w.create).toHaveBeenCalledTimes(0);
  expect(await w.result()).toBe("# Обсуждение");
  expect(readdirSync(w.box.root).filter((name) => name.startsWith(".imperium-"))).toEqual([]);
});

it.each(["decline", "absorb"])("незавершённое намерение допускает выбор %s по новой вершине", async (choice) => {
  const w = await fixture();
  w.loseStage();
  expect(await w.press("own")).toMatchObject({ status: "rejected", error: { code: "handoff_failed" } });
  const newer = w.box.path("новый итог");
  await w.box.git(w.repo, "worktree", "add", "-q", newer, "imperium/c1");
  w.box.write(join(newer, "docs/imperium/c1/brief.md"), "Кандидат: C\nИсточник: Библиотека C\n");
  const head = await w.box.commit(newer, "Новый итог");
  await w.box.git(w.repo, "worktree", "remove", newer);
  await w.t.reload();
  expect(await w.press(choice, { shown_head: head, note: "Пересмотрено" })).toMatchObject({ status: "ok" });
  expect(await w.result()).toContain("Пересмотрено");
  expect(w.create).toHaveBeenCalledTimes(choice === "decline" ? 0 : 1);
});

it("повтор после потери подготовки удаляет записанный каталог и оставляет чужой", async () => {
  const w = await fixture();
  w.loseStage();
  const cmd = w.command("own");
  expect(await w.rpc("pipeline.run.choose", cmd)).toMatchObject({ status: "rejected" });
  const owned = readdirSync(w.box.root).filter((name) => name.startsWith(".imperium-"));
  expect(owned).toHaveLength(1);
  const foreign = w.box.path(".imperium-Ab123x");
  mkdirSync(foreign);
  w.box.write(join(foreign, "keep.txt"), "оставить");
  await w.t.reload();
  expect(await w.rpc("pipeline.run.choose", cmd)).toMatchObject({ status: "ok" });
  expect(w.box.exists(w.box.path(owned[0]!))).toBe(false);
  expect(w.box.read(join(foreign, "keep.txt"))).toBe("оставить");
});

it("остановка после перезапуска удаляет временный каталог потерянной подготовки", async () => {
  const w = await fixture();
  w.loseStage();
  expect(await w.press("own")).toMatchObject({ status: "rejected" });
  await w.t.reload();
  const body = w.t.envelope("pipeline.run.stop", {}, { scope: { campaign: "c1" }, expected_rev: w.rev() });
  expect(await w.rpc("pipeline.run.stop", body)).toMatchObject({ status: "ok" });
  expect(w.chosen()).toEqual({ state: "stopped", result: null });
  expect(readdirSync(w.box.root).filter((name) => name.startsWith(".imperium-"))).toEqual([]);
});

it("очищает источник владельца в RESULT.md", async () => {
  const w = await fixture();
  const sample = "ghp_" + "0123456789abcdefghijklmnopqrstuvwxyz";
  expect(await w.press("use", { source: `Пакет B ${sample}` })).toMatchObject({ status: "ok" });
  expect(await w.result()).toContain("Источник: Пакет B [redacted]");
  expect(await w.result()).not.toContain(sample);
});

it("подключение без указанного источника помечает предложение Штаба", async () => {
  const w = await fixture();
  expect(await w.press("use", { integrate: true })).toMatchObject({ status: "ok" });
  expect(await w.result()).toContain("Источник, предложенный Штабом: /предложено/агентом");
});

it("пустой каталог, появившийся во время подготовки, сохраняет inode и содержимое", async () => {
  const w = await fixture();
  const path = w.box.path("Atlas");
  let inode: number | undefined;
  w.onStaged(() => {
    mkdirSync(path);
    inode = statSync(path).ino;
  });
  expect(await w.press("own")).toMatchObject({ status: "rejected", error: { code: "handoff_failed", params: { step: "directory" } } });
  expect(inode).toBeDefined();
  expect(statSync(path).ino).toBe(inode);
  expect(readdirSync(path)).toEqual([]);
  expect(w.create).toHaveBeenCalledTimes(0);
});

it("при потере ответа после переименования продукт восстанавливается по записанному коммиту", async () => {
  const w = await fixture();
  const cmd = w.command("own");
  const path = w.box.path("Atlas");
  w.losePublish();
  expect(await w.rpc("pipeline.run.choose", cmd)).toMatchObject({ status: "rejected", error: { code: "handoff_failed", params: { step: "git" } } });
  const head = await w.box.git(path, "rev-parse", "HEAD");
  expect(w.create).toHaveBeenCalledTimes(0);
  await w.t.reload();
  expect(await w.rpc("pipeline.run.choose", cmd)).toMatchObject({ status: "ok" });
  expect(await w.box.git(path, "rev-parse", "HEAD")).toBe(head);
  expect(w.create).toHaveBeenCalledTimes(1);
  expect(readdirSync(w.box.root).filter((name) => name.startsWith(".imperium-"))).toEqual([]);
});

it("иной формат хешей отклоняет форк и оставляет доступным другой выбор", async () => {
  const w = await fixture();
  const source = await w.box.repo("Источник", "sha256");
  await w.box.commit(source, "Первый");
  expect(await w.press("fork", { source })).toMatchObject({
    status: "rejected", error: { code: "source_invalid", params: { reason: "not_repository" } },
  });
  expect(w.box.exists(w.box.path("Atlas"))).toBe(false);
  expect(w.create).toHaveBeenCalledTimes(0);
  expect(await w.press("own")).toMatchObject({ status: "ok" });
});

it("после сдвига ветки чтение показывает текущие SHA и brief и позволяет выбрать заново", async () => {
  const w = await fixture();
  const newer = w.box.path("другой итог");
  await w.box.git(w.repo, "worktree", "add", "-q", newer, "imperium/c1");
  w.box.write(join(newer, "docs/imperium/c1/brief.md"), "Кандидат: C\nТолько Linux.\n");
  const head = await w.box.commit(newer, "Новый итог");
  await w.box.git(w.repo, "worktree", "remove", newer);
  expect(await w.press("own")).toMatchObject({ status: "rejected", error: { code: "result_shown_changed" } });
  expect(await w.rpc("view.run", { runId: "c1" })).toMatchObject({
    value: { run: { resultHead: head, projectChoice: { brief: "Кандидат: C\nТолько Linux.\n" } } },
  });
  expect(await w.press("decline", { shown_head: head, note: "Не подходит" })).toMatchObject({ status: "ok" });
});

it("повтор записи решения использует путь owner.produces", async () => {
  const w = await fixture(true, "ИТОГ.md");
  const cmd = w.command("decline", { note: "Не подходит" });
  w.loseResult();
  expect(await w.rpc("pipeline.run.choose", cmd)).toMatchObject({ status: "rejected", error: { code: "handoff_failed", params: { step: "result" } } });
  const written = await w.box.git(w.repo, "rev-parse", "imperium/c1");
  expect(written).not.toBe(w.head);
  await w.t.reload();
  expect(await w.rpc("pipeline.run.choose", cmd)).toMatchObject({ status: "ok" });
  expect(await w.result()).toContain("Замечание владельца: Не подходит");
  expect(await w.box.git(w.repo, "rev-parse", "imperium/c1")).toBe(written);
});

it("поглощение без источника отделяет предложение Штаба от решения владельца", async () => {
  const w = await fixture();
  expect(await w.press("absorb")).toMatchObject({ status: "ok" });
  expect(await w.result()).toContain("Источник, предложенный Штабом: /предложено/агентом");
  expect(await w.result()).not.toContain("\nИсточник: /предложено/агентом");
  const child = w.t.port.get<{ goal: string }>("SELECT goal FROM campaign c JOIN pipeline_run r ON r.campaign_id = c.id WHERE r.pipeline_id = 'development'")!;
  expect(child.goal).toContain("Источник, предложенный Штабом: /предложено/агентом");
});
