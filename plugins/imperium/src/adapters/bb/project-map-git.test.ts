import { afterEach, expect, it } from "vitest";
import { createRequestBranchHandlers } from "./request-branch-host.ts";
import { collectRepoFacts } from "./projects-repo-facts-host.ts";
import { readProjectMapChanges } from "./project-map-git.ts";
import { createSandbox } from "../../../tests/support/p3c-repo-facts.ts";

let sandbox: ReturnType<typeof createSandbox> | undefined;
afterEach(() => sandbox?.close());

it("сравнивает закреплённый коммит с HEAD, сохраняет имена Git и замечает отсутствующий коммит", async () => {
  sandbox = createSandbox();
  const repository = await sandbox.repo("map");
  const original = await sandbox.commit(repository, "Исходное дерево");
  const signal = new AbortController().signal;
  expect(await readProjectMapChanges({ path: repository, commit: original }, signal))
    .toEqual({ ok: true, head: original, changedPaths: [] });
  sandbox.write(sandbox.path("map", "файл с\nпробелом.ts"), "новый файл\n");
  await sandbox.git(repository, "add", "-A");
  await sandbox.git(repository, "commit", "-qm", "Новый файл");
  const head = await sandbox.git(repository, "rev-parse", "HEAD");
  expect(await readProjectMapChanges({ path: repository, commit: original }, signal))
    .toEqual({ ok: true, head, changedPaths: ["файл с\nпробелом.ts"] });
  expect(await readProjectMapChanges({ path: repository, commit: "5555555555555555555555555555555555555555" }, signal))
    .toEqual({ ok: false, reason: "base_unrelated" });
  expect(await readProjectMapChanges({ path: repository, commit: head }, signal)).toEqual({ ok: true, head, changedPaths: [] });
  await sandbox.git(repository, "checkout", "--detach", original);
  expect(await readProjectMapChanges({ path: repository, commit: head }, signal))
    .toEqual({ ok: true, head: original, changedPaths: ["файл с\nпробелом.ts"] });
});

it("не начинает чтение отменённого вызова", async () => {
  const signal = AbortSignal.abort();
  expect(await readProjectMapChanges({ path: "/nonexistent-project", commit: "5555555555555555555555555555555555555555" }, signal))
    .toEqual({ ok: false });
});

it("явная основная ветка читается даже из другой ветки, а параметры Git отвергаются", async () => {
  sandbox = createSandbox();
  const repo = await sandbox.repo("map");
  const original = await sandbox.commit(repo, "Исходное дерево");
  const primary = await sandbox.commit(repo, "Основная ветка продвинулась");
  await sandbox.git(repo, "checkout", "-qb", "feature", original);
  const signal = new AbortController().signal;
  expect(await readProjectMapChanges({ path: repo, commit: original, branch: "main" }, signal))
    .toMatchObject({ ok: true, head: primary });
  const feature = await sandbox.commit(repo, "Другая история");
  expect(await readProjectMapChanges({ path: repo, commit: feature, branch: "main" }, signal))
    .toEqual({ ok: true, head: primary, changedPaths: ["f2.txt", "f3.txt"] });
  expect(await collectRepoFacts({ path: repo, branch: "main" }, { signal })).toMatchObject({ ok: true, headCommit: primary });
  expect(await collectRepoFacts({ path: repo }, { signal })).toMatchObject({ ok: true, headCommit: feature });
  expect(await sandbox.git(repo, "branch", "--show-current")).toBe("feature");
  expect(await readProjectMapChanges({ path: repo, commit: original, branch: "--help" }, signal))
    .toEqual({ ok: false });
});

it("принимает название основной ветки с кириллицей, точкой и косой чертой", async () => {
  sandbox = createSandbox();
  const repo = await sandbox.repo("map");
  const original = await sandbox.commit(repo, "Исходное дерево");
  const branch = "выпуск/основная.2";
  await sandbox.git(repo, "branch", branch, original);
  const signal = new AbortController().signal;
  expect(await readProjectMapChanges({ path: repo, commit: original, branch }, signal))
    .toEqual({ ok: true, head: original, changedPaths: [] });
  expect(await collectRepoFacts({ path: repo, branch }, { signal })).toMatchObject({ ok: true, headCommit: original });
  expect(await createRequestBranchHandlers().tidyAttemptHead({ repository: repo, request: "code-graph", branch },
    { signal, experimental_paths: { dataDir: sandbox.root } })).toEqual({ ok: true, head: original });
  for (const invalid of ["-основная", "основная..2", "основная/.скрытая", "основная/выпуск.lock", "основная@{1}"]) {
    expect(await readProjectMapChanges({ path: repo, commit: original, branch: invalid }, signal)).toEqual({ ok: false });
  }
});
