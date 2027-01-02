// К3 (T1575): ветка заявки и слияние на настоящем временном репозитории, через host-вход плагина.
import * as processSdk from "@get-bb/plugin-sdk/process";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import entry from "../../../host.ts";
import { createSandbox, type Sandbox } from "../../../tests/support/p3c-repo-facts.ts";
import { testerScope } from "../../core/application/ops/tester-scope.ts";
import { namedService } from "../../core/domain/service-paths.ts";
import { outsideTests, type CopyChange } from "../../core/domain/test-files.ts";
import { createGitLaunch, RepoGitRefused, type GitLaunch } from "./projects-repo-facts-host.ts";
import { createRequestBranchHandlers, createRequestGit } from "./request-branch-host.ts";
import * as tester from "./tester-disable.ts";

const BRANCH = "imperium/run-1";
const ANNA = { name: "Анна Тестовая", email: "owner@example.invalid" };

let s: Sandbox;
let repo: string;
let data: string;
let base: string;

beforeEach(async () => {
  s = createSandbox();
  repo = await s.repo("project");
  s.write(join(repo, "README.txt"), "одна строка\n");
  base = await s.commit(repo, "начало");
  data = s.path("data");
  mkdirSync(data);
  // Настройки git «владельца» — только свои: настоящие настройки машины тест не читает.
  mkdirSync(s.path("home"));
  vi.stubEnv("HOME", s.path("home"));
  vi.stubEnv("XDG_CONFIG_HOME", s.path("home", "config"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  s.close();
});

const ownerConfig = (text: string) => s.write(s.path("home", ".gitconfig"), text);

const host = () => experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: data, tempDir: s.path() } });
const open = (from = base, request = "run-1") => host().experimental_call("openRequestBranch", { repository: repo, request, base: from });
const merge = (source: string, request = "run-1") => host().experimental_call("mergeIntoRequestBranch", { repository: repo, request, source });
const head = (ref = BRANCH) => s.git(repo, "rev-parse", ref);
it("читает область по вершине Git без рабочей копии", async () => {
  await open();
  s.write(join(repo, "заметка.txt"), "Строка\n");
  await s.git(repo, "add", "заметка.txt");
  await s.git(repo, "commit", "-m", "Заметка");
  const candidate = await head("HEAD");
  expect(await host().experimental_call("cardScope", { repository: repo, request: "run-1", head: candidate })).toEqual({
    ok: true, files: [{ path: "заметка.txt", previous: null, lines: 1, kind: "source" }],
  });
});

it("для схемы читает точку создания копии и не включает соседнее слияние в её разницу", async () => {
  await open();
  const path = s.path("scheme-card");
  await s.git(repo, "worktree", "add", "-b", "scheme-card", path, BRANCH);
  await s.git(repo, "switch", BRANCH);
  put(join(repo, "neighbor.go"), "package adjacent\n");
  await s.git(repo, "add", "neighbor.go");
  await s.git(repo, "commit", "-m", "Соседняя карточка");
  const neighbor = await s.git(repo, "rev-parse", "HEAD");
  put(join(path, "own.go"), "package own\n");
  await s.git(path, "add", "own.go");
  await s.git(path, "commit", "-m", "Сдача");
  const candidate = await s.git(path, "rev-parse", "HEAD");
  const origin = await s.git(path, "rev-parse", "HEAD^");
  put(join(path, "loose.go"), "package loose\n");
  expect(await host().experimental_call("schemeGraphBasis", { repository: repo, request: "run-1", path })).toEqual({
    ok: true, base: origin, paths: ["loose.go", "own.go"], added: ["loose.go", "own.go"],
  });
  expect(await host().experimental_call("schemeGraphBasis", { repository: repo, request: "run-1", path, head: candidate })).toEqual({
    ok: true, base: origin, paths: ["own.go"], added: ["own.go"],
  });
  await s.git(path, "merge", "--no-edit", BRANCH);
  const merged = await s.git(path, "rev-parse", "HEAD");
  expect(await host().experimental_call("schemeGraphBasis", { repository: repo, request: "run-1", path, head: merged })).toEqual({
    ok: true, base: origin, inherited: neighbor, paths: ["neighbor.go", "own.go"], added: ["own.go"],
  });
  expect(await host().experimental_call("schemeGraphBasis", { repository: repo, request: "run-1", base: origin, head: merged })).toEqual({
    ok: true, base: origin, paths: ["neighbor.go", "own.go"], added: ["neighbor.go", "own.go"],
  });
});

it("читает изменённые имена без анализа тестов, записи индекса и временных файлов", async () => {
  const test = "src/app.test.ts";
  put(join(repo, test), "it('проверяет', () => {});\n");
  const since = await s.commit(repo, "Добавить тест");
  const path = s.path("graph-card");
  await s.git(repo, "worktree", "add", "--detach", path, since);
  await s.git(repo, "config", "extensions.worktreeConfig", "true");
  await s.git(path, "config", "--worktree", "core.filemode", "false");
  put(join(path, test), "it.skip('проверяет', () => {});\n");
  put(join(path, "src/new.ts"), "export const value = 1;\n");
  const index = await s.git(path, "rev-parse", "--path-format=absolute", "--git-path", "index");
  const before = readFileSync(index);
  const roots = readdirSync(s.path());
  vi.stubEnv("TMPDIR", s.path("недоступный-временный-каталог"));
  const analysis = vi.spyOn(tester, "testDisabled");
  try {
    expect(await host().experimental_call("readCopyChangedPaths", { repository: repo, request: "run-1", path, since })).toEqual({
      ok: true, paths: ["src/app.test.ts", "src/new.ts"],
    });
    expect(analysis).not.toHaveBeenCalled();
    expect(readFileSync(index).equals(before)).toBe(true);
    expect(readdirSync(s.path())).toEqual(roots);
    expect(readdirSync(data)).toEqual([]);
    await s.git(path, "config", "--worktree", "include.path", "/dev/null");
    expect(await host().experimental_call("readCopyChangedPaths", { repository: repo, request: "run-1", path, since })).toEqual({
      ok: false, reason: "repo_config_not_allowed", setting: "include.path", configFile: "config.worktree рабочей копии",
    });
  } finally { analysis.mockRestore(); }
});

it("не переносит правку карточки на защищённое имя, переименованное в ветке заявки", async () => {
  await s.git(repo, "switch", "-c", "card-scope", base);
  s.write(join(repo, "README.txt"), "Правка автора\n");
  const candidate = await s.commit(repo, "Карточка");
  await open();
  await s.git(repo, "switch", BRANCH);
  await s.git(repo, "mv", "README.txt", "private.txt");
  const before = await s.commit(repo, "Переименование в заявке");
  await s.git(repo, "switch", "main");

  const input = { repository: repo, request: "run-1", source: candidate,
    protection: { protectedPaths: ["PRIVATE.TXT"], allowedPaths: [] as string[] } };
  expect(await host().experimental_call("mergeIntoRequestBranch", input)).toEqual({
    ok: true, outcome: "protected_paths", head: before, files: ["private.txt"],
  });
  expect(await head()).toBe(before);
  expect(await s.git(repo, "show", `${BRANCH}:private.txt`)).toBe("одна строка");
  expect(await host().experimental_call("mergeIntoRequestBranch", {
    ...input, protection: { ...input.protection, allowedPaths: ["PRIVATE.TXT"] },
  })).toMatchObject({ outcome: "protected_paths" });
  expect(await host().experimental_call("mergeIntoRequestBranch", {
    ...input, protection: { ...input.protection, allowedPaths: ["private.txt"] },
  })).toMatchObject({ outcome: "merged" });
  expect(await s.git(repo, "show", `${BRANCH}:private.txt`)).toBe("Правка автора");
});

it("правку через символическую ссылку ловит по фактическому защищённому пути", async () => {
  symlinkSync("README.txt", join(repo, "alias"));
  const linked = await s.commit(repo, "Ссылка");
  await open(linked);
  writeFileSync(join(repo, "alias"), "Правка через ссылку\n");
  const candidate = await s.commit(repo, "Карточка");
  expect(await host().experimental_call("mergeIntoRequestBranch", { repository: repo, request: "run-1", source: candidate,
    protection: { protectedPaths: ["README.txt"], allowedPaths: [] },
  })).toEqual({ ok: true, outcome: "protected_paths", files: ["README.txt"], head: linked });
  expect(await head()).toBe(linked);
});

const local = (branch: string) => `refs/heads/${branch}`;
const kept = (sha: string) => `refs/imperium/kept/${sha}`;
const refExists = async (ref: string) => (await s.run(repo, ["show-ref", "--verify", "--quiet", ref])).code;
const tidyCard = (branch: string, head: string, accepted = false) => ({ repository: repo, request: "run-1", defaultBranch: "main", kind: "card" as const, branch, head, accepted });
const tidyRun = (head: string) => ({ repository: repo, request: "run-1", defaultBranch: "main", kind: "request" as const, head });
const tidyContext = () => ({ signal: new AbortController().signal, experimental_paths: { dataDir: data } });
const deletes = (args: readonly string[], branch: string) =>
  args.slice(-4).join(" ") === `branch -D -- ${branch}` || args.slice(-2)[0] === local(branch) && args.includes("-d");

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  s.write(path, text);
}

/** Ветка карточки от вершины ветки заявки с одним коммитом: файл `file` с содержимым `text`. */
async function card(name: string, file: string, text: string, from = BRANCH): Promise<string> {
  const dir = s.path(`card-${name}`);
  await s.git(repo, "worktree", "add", "-q", "-b", name, dir, from);
  put(join(dir, file), text);
  await s.git(dir, "add", "-A");
  await s.git(dir, "commit", "-q", "-m", name);
  return s.git(dir, "rev-parse", "HEAD");
}

describe("ветка заявки", () => {
  it("уборка различает отсутствующую ссылку и недоступный объект её вершины", async () => {
    await open();
    const submitted = await card("object-offline", "example.json", "{}");
    await s.git(repo, "worktree", "remove", s.path("card-object-offline"));
    const offline = join(repo, ".git", "objects", submitted.slice(0, 2), submitted.slice(2));
    renameSync(offline, s.path("offline"));
    const observe = (branch: string) => host().experimental_call("tidyAttemptHead", { repository: repo, request: "run-1", branch });
    expect(await observe("missing")).toEqual({ ok: true, head: null });
    expect(await observe("object-offline")).toEqual({ ok: false, reason: "git_failed" });
    expect(await host().experimental_call("tidyRequestRef", tidyCard("object-offline", submitted)))
      .toEqual({ ok: false, reason: "git_failed" });
    renameSync(s.path("offline"), offline);
    expect(await observe("object-offline")).toEqual({ ok: true, head: submitted });
  });

  it.each([["полностью перенесён", false], ["оставлен код пробы", true]] as const)(
    "переписанный коммит: %s", async (_label, unmerged) => {
      await open();
      const dir = s.path("tidy-discussion");
      await s.git(repo, "worktree", "add", "-qb", "feature/tidy-discussion", dir, BRANCH);
      put(join(dir, "docs/imperium/run-1/trial.md"), "Проба");
      if (unmerged) put(join(dir, "trial.js"), "пробный код");
      await s.git(dir, "add", "-A");
      await s.git(dir, "commit", "-qm", "проба");
      const submitted = await s.git(dir, "rev-parse", "HEAD");
      expect(await host().experimental_call("mergeIntoRequestBranch", {
        repository: repo, request: "run-1", source: submitted, discussion: {},
      })).toMatchObject({ ok: true, outcome: "merged" });
      expect((await s.run(repo, ["merge-base", "--is-ancestor", submitted, BRANCH])).code).toBe(1);
      const inspect = () => host().experimental_call("inspectCardCopy", {
        repository: repo, request: "run-1", path: dir, submission: { branch: "feature/tidy-discussion", head: submitted, accepted: true },
      });
      expect(await inspect()).toEqual({ ok: true, files: 0, unmerged });
      expect(await host().experimental_call("inspectCardCopy", { repository: repo, request: "run-1", path: dir }))
        .toEqual({ ok: true, files: 0, unmerged: true });
      put(join(dir, "docs/imperium/run-1/trial.md"), "после сдачи");
      expect(await inspect()).toMatchObject({ ok: true, files: 1 });
      await s.commit(dir, "правка после сдачи");
      expect(await inspect()).toEqual({ ok: true, files: 0, unmerged: true });
    },
  );

  it("убирает только записанную закрытую ветку и переживает потерю ответа", async () => {
    await open();
    const dir = s.path("card-card-tidy");
    const submitted = await card("card-tidy", "docs/imperium/run-1/trial.md", "проба");
    expect(await host().experimental_call("mergeIntoRequestBranch", {
      repository: repo, request: "run-1", source: submitted, discussion: {},
    })).toMatchObject({ ok: true, outcome: "merged" });
    await s.git(repo, "branch", "card-tidy-foreign", submitted);
    const tidy = () => host().experimental_call("tidyRequestRef", {
      ...tidyCard("card-tidy", submitted, true),
    });
    expect(await tidy()).toEqual({ ok: true, outcome: "in_use" });
    await s.git(repo, "worktree", "remove", dir);
    const moved = await s.commit(repo, "другая вершина");
    await s.git(repo, "branch", "-f", "card-tidy", moved);
    expect(await tidy()).toEqual({ ok: true, outcome: "keep" });
    expect(await head("card-tidy")).toBe(moved);
    await s.git(repo, "branch", "-f", "card-tidy", submitted);
    expect(await tidy()).toEqual({ ok: true, outcome: "deleted" });
    expect(await tidy()).toEqual({ ok: true, outcome: "missing" });
    expect(await head("card-tidy-foreign")).toBe(submitted);
  });

  it("ветка заявки удаляется только после вливания её точной вершины в основную", async () => {
    await open();
    const submitted = await card("evidence", "example.json", "{}");
    await s.git(repo, "branch", "-f", BRANCH, submitted);
    const tidy = () => host().experimental_call("tidyRequestRef", {
      repository: repo, request: "run-1", defaultBranch: "main", kind: "request", head: submitted,
    });
    expect(await tidy()).toEqual({ ok: true, outcome: "keep" });
    await s.git(repo, "merge", "--ff-only", BRANCH);
    expect(await tidy()).toEqual({ ok: true, outcome: "deleted" });
    expect(await tidy()).toEqual({ ok: true, outcome: "missing" });
    expect(await head("main")).toBe(submitted);
  });

  it("уборка сохраняет ветку, которую сдвинули прямо перед удалением", async () => {
    await open();
    const submitted = await card("card-race", "example.json", "{}");
    await merge(submitted);
    await s.git(repo, "worktree", "remove", s.path("card-card-race"));
    const moved = await s.commit(repo, "новая вершина");
    const real = createGitLaunch();
    const launch: GitLaunch = async (args, options) => {
      if (args.includes("update-ref") && args.includes(kept(submitted))) {
        await s.git(repo, "branch", "-f", "card-race", moved);
      }
      return real(args, options);
    };
    const handlers = createRequestBranchHandlers({ launch });
    const context = { signal: new AbortController().signal, experimental_paths: { dataDir: data } };
    expect(await handlers.tidyRequestRef({
      repository: repo, request: "run-1", defaultBranch: "main", kind: "card", branch: "card-race", head: submitted,
    }, context)).toEqual({ ok: true, outcome: "keep" });
    expect(await head("card-race")).toBe(moved);
  });

  it("после обрыва и отката основной скрытая ссылка сохраняет итог даже после git gc", async () => {
    await open();
    const submitted = await card("evidence", "example.json", "{}");
    await s.git(repo, "worktree", "remove", s.path("card-evidence"));
    await s.git(repo, "branch", "-D", "evidence");
    await s.git(repo, "branch", "-f", BRANCH, submitted);
    await s.git(repo, "merge", "--ff-only", BRANCH);
    const real = createGitLaunch();
    const launch: GitLaunch = async (args, options) => {
      const answer = await real(args, options);
      if (deletes(args, BRANCH) && answer.code === 0) {
        await s.git(repo, "reset", "--hard", base);
        throw new Error("прерван ответ после удаления");
      }
      return answer;
    };
    expect(await createRequestBranchHandlers({ launch }).tidyRequestRef(tidyRun(submitted), tidyContext()))
      .toEqual({ ok: false, reason: "git_failed" });
    expect(await refExists(local(BRANCH))).toBe(1);
    expect(await refExists(kept(submitted))).toBe(0);
    expect(await head("main")).toBe(base);
    await s.git(repo, "reflog", "expire", "--expire=now", "--expire-unreachable=now", "--all");
    await s.git(repo, "gc", "--prune=now");
    expect(await head(kept(submitted))).toBe(submitted);
    await s.git(repo, "branch", "returned", kept(submitted));
    expect(await head("returned")).toBe(submitted);
  });

  it("коммит, убранный из ветки до уборки, остаётся достижимым и после git gc", async () => {
    await open();
    const dir = s.path("card-card-undone");
    const submitted = await card("card-undone", "example.json", "{}");
    const undone = await s.commit(dir, "проба владельца");
    await s.git(dir, "reset", "-q", "--hard", submitted);
    await merge(submitted);
    await s.git(repo, "worktree", "remove", dir);
    expect(await host().experimental_call("tidyRequestRef", tidyCard("card-undone", submitted))).toEqual({ ok: true, outcome: "deleted" });
    await s.git(repo, "reflog", "expire", "--expire=now", "--expire-unreachable=now", "--all");
    await s.git(repo, "gc", "--prune=now");
    expect(await head(kept(undone))).toBe(undone);
    expect(await head(kept(submitted))).toBe(submitted);
  });

  it("старый SHA единственной записи журнала тоже закрепляется", async () => {
    await open();
    const dir = s.path("card-card-old");
    const submitted = await card("card-old", "example.json", "{}");
    const undone = await s.commit(dir, "старая проба владельца");
    await s.git(dir, "reset", "-q", "--hard", submitted);
    await merge(submitted);
    await s.git(repo, "worktree", "remove", dir);
    const log = join(repo, ".git/logs/refs/heads/card-old");
    writeFileSync(log, `${readFileSync(log, "utf8").trimEnd().split("\n").at(-1)}\n`);
    expect(readFileSync(log, "utf8").startsWith(`${undone} ${submitted} `)).toBe(true);
    expect(await host().experimental_call("tidyRequestRef", tidyCard("card-old", submitted))).toEqual({ ok: true, outcome: "deleted" });
    expect(await head(kept(undone))).toBe(undone);
  });

  it("нечитаемый журнал оставляет ветку", async () => {
    await open();
    const submitted = await card("card-locked", "example.json", "{}");
    await merge(submitted);
    await s.git(repo, "worktree", "remove", s.path("card-card-locked"));
    const log = join(repo, ".git/logs/refs/heads/card-locked");
    chmodSync(log, 0o000);
    expect(await host().experimental_call("tidyRequestRef", tidyCard("card-locked", submitted))).toEqual({ ok: true, outcome: "keep" });
    chmodSync(log, 0o600);
    expect(await head("card-locked")).toBe(submitted);
  });

  it.each([
    ["объект недоступен", (sha: string) => `${"1".repeat(40)} ${sha} a <a@a> 1700000000 +0000\treset\n`],
    ["строка оборвана", (sha: string) => `${sha} ${sha}`],
    ["длины SHA разные", (sha: string) => `${"0".repeat(64)} ${sha} a <a@a> 1700000000 +0000\treset\n`],
  ])("журнал, которому нельзя верить, оставляет ветку: %s", async (_name, text) => {
    await open();
    const submitted = await card("card-odd", "example.json", "{}");
    await merge(submitted);
    await s.git(repo, "worktree", "remove", s.path("card-card-odd"));
    writeFileSync(join(repo, ".git/logs/refs/heads/card-odd"), text(submitted));
    expect(await host().experimental_call("tidyRequestRef", tidyCard("card-odd", submitted))).toEqual({ ok: true, outcome: "keep" });
    expect(await head("card-odd")).toBe(submitted);
  });

  it("журнал, сменившийся после намерения, закрепляется перед удалением", async () => {
    await open();
    const submitted = await card("card-moved", "example.json", "{}");
    await merge(submitted);
    await s.git(repo, "worktree", "remove", s.path("card-card-moved"));
    const other = await card("card-other", "other.json", "{}");
    const log = join(repo, ".git/logs/refs/heads/card-moved");
    const real = createGitLaunch();
    const launch: GitLaunch = async (args, options) => {
      const answer = await real(args, options);
      if (args.includes("update-ref") && args.some((arg) => arg.startsWith("refs/imperium/tidy/"))) {
        writeFileSync(log, `${other} ${submitted} a <a@a> 1700000000 +0000\treset\n`);
      }
      return answer;
    };
    expect(await createRequestBranchHandlers({ launch }).tidyRequestRef(tidyCard("card-moved", submitted), tidyContext()))
      .toEqual({ ok: true, outcome: "deleted" });
    expect(await head(kept(other))).toBe(other);
  });

  it("откат основной до удаления оставляет ветку заявки", async () => {
    await open();
    const submitted = await card("evidence", "example.json", "{}");
    await s.git(repo, "branch", "-f", BRANCH, submitted);
    await s.git(repo, "merge", "--ff-only", BRANCH);
    const real = createGitLaunch();
    const launch: GitLaunch = async (args, options) => {
      const answer = await real(args, options);
      if (args.includes("update-ref") && args.includes(kept(submitted))) await s.git(repo, "reset", "--hard", base);
      return answer;
    };
    expect(await createRequestBranchHandlers({ launch }).tidyRequestRef(tidyRun(submitted), tidyContext()))
      .toEqual({ ok: true, outcome: "keep" });
    expect(await head(BRANCH)).toBe(submitted);
    expect(await head("main")).toBe(base);
  });

  it("обрыв после записи намерения оставляет одноимённую ветку даже при повторе", async () => {
    await open();
    const submitted = await card("card-stop", "example.json", "{}");
    await merge(submitted);
    await s.git(repo, "worktree", "remove", s.path("card-card-stop"));
    const real = createGitLaunch();
    const launch: GitLaunch = (args, options) => {
      if (deletes(args, "card-stop")) throw new Error("прерван вызов Git до удаления");
      return real(args, options);
    };
    const input = tidyCard("card-stop", submitted);
    expect(await createRequestBranchHandlers({ launch }).tidyRequestRef(input, tidyContext()))
      .toEqual({ ok: false, reason: "git_failed" });
    expect(await host().experimental_call("tidyRequestRef", input)).toEqual({ ok: true, outcome: "keep" });
    expect(await head("card-stop")).toBe(submitted);
  });

  it("Git сохраняет ветку, которую открыли перед удалением; новый коммит не теряет родителя", async () => {
    await open();
    const submitted = await card("card-race", "example.json", "{}");
    await merge(submitted);
    await s.git(repo, "worktree", "remove", s.path("card-card-race"));
    const dir = s.path("reopened");
    const real = createGitLaunch();
    const launch: GitLaunch = async (args, options) => {
      if (!deletes(args, "card-race")) return real(args, options);
      await s.git(repo, "worktree", "add", "-q", dir, "card-race");
      const answer = await real(args, options);
      await s.commit(dir, "правка владельца");
      return answer;
    };
    expect(await createRequestBranchHandlers({ launch }).tidyRequestRef(tidyCard("card-race", submitted), tidyContext()))
      .toEqual({ ok: true, outcome: "keep" });
    expect(await s.git(dir, "rev-parse", "HEAD^")).toBe(submitted);
    expect(await refExists(kept(submitted))).toBe(0);
    expect(await refExists(local("card-race"))).toBe(0);
  });

  it("Git отказывает в удалении ветки, пока в её копии остановился rebase", async () => {
    await open();
    const submitted = await card("rebasing", "README.txt", "автор");
    const dir = s.path("card-rebasing");
    await merge(submitted);
    put(join(repo, "README.txt"), "основная");
    const onto = await s.commit(repo, "другая строка в основной");
    expect((await s.run(dir, ["rebase", "main"])).code).toBe(1);
    expect(await s.git(dir, "rev-parse", "HEAD")).toBe(onto);
    expect(await host().experimental_call("tidyRequestRef", tidyCard("rebasing", submitted)))
      .toEqual({ ok: true, outcome: "keep" });
    expect(await head("rebasing")).toBe(submitted);
  });

  it("после amend с удалённым файлом дерево второго родителя не позволяет убрать карточку", async () => {
    await open();
    const file = "docs/imperium/run-1/trial.md";
    const submitted = await card("discussion", file, "проба");
    expect(await host().experimental_call("mergeIntoRequestBranch", {
      repository: repo, request: "run-1", source: submitted, discussion: {},
    })).toMatchObject({ ok: true, outcome: "merged" });
    const dir = s.path("amend");
    await s.git(repo, "worktree", "add", "-q", dir, BRANCH);
    await s.git(dir, "rm", "--", file);
    await s.git(dir, "commit", "--amend", "--no-edit");
    await s.git(repo, "worktree", "remove", dir);
    await s.git(repo, "worktree", "remove", s.path("card-discussion"));
    expect(await s.git(repo, "show", `${BRANCH}^2:${file}`)).toBe("проба");
    expect(await host().experimental_call("tidyRequestRef", tidyCard("discussion", submitted, true)))
      .toEqual({ ok: true, outcome: "keep" });
    expect(await head("discussion")).toBe(submitted);
  });

  it("без скрытой ссылки на сохранённый коммит ветка остаётся", async () => {
    await open();
    const submitted = await card("keep-locked", "example.json", "{}");
    await merge(submitted);
    await s.git(repo, "worktree", "remove", s.path("card-keep-locked"));
    put(join(repo, ".git", kept(submitted) + ".lock"), "");
    expect(await host().experimental_call("tidyRequestRef", tidyCard("keep-locked", submitted)))
      .toEqual({ ok: false, reason: "git_busy" });
    expect(await head("keep-locked")).toBe(submitted);
  });

  it("ссылка основной ветки на ветку заявки не считается вливанием", async () => {
    await open();
    await s.git(repo, "symbolic-ref", "refs/heads/alias", "refs/heads/imperium/run-1");
    expect(await host().experimental_call("tidyRequestRef", {
      repository: repo, request: "run-1", defaultBranch: "alias", kind: "request", head: base,
    })).toEqual({ ok: true, outcome: "keep" });
    expect(await head()).toBe(base);
  });

  it("ключ hook.* в config.worktree останавливает создание ветки до update-ref", async () => {
    s.configure(repo, "extensions", "worktreeConfig = true");
    const marker = s.path("git-config-marker");
    s.write(join(repo, ".git", "config.worktree"), `[hook "fixture"]\n\tcommand = ${marker}\n`);
    expect(await open()).toEqual({
      ok: false, reason: "repo_config_not_allowed", setting: "hook.*.command", configFile: ".git/config.worktree",
    });
    expect((await s.run(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${BRANCH}`])).code).toBe(1);
    expect(s.exists(marker)).toBe(false);
  });

  it.each(["до записи", "после записи"])("изменились настройки %s: отказ, новая ветка отсутствует", async (when) => {
    const real = createGitLaunch();
    const launch: GitLaunch = async (args, options) => {
      if (when === "до записи" && args.includes(`${base}^{commit}`)) s.configure(repo, "gc", "auto = 0");
      const result = await real(args, options);
      if (when === "после записи" && args.includes("update-ref")) s.configure(repo, "gc", "auto = 0");
      return result;
    };
    const handlers = createRequestBranchHandlers({ launch });
    const context = { signal: new AbortController().signal, experimental_paths: { dataDir: data } };
    expect(await handlers.openRequestBranch({ repository: repo, request: "run-1", base }, context))
      .toEqual({ ok: false, reason: "repo_config_changed" });
    expect((await s.run(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${BRANCH}`])).code).toBe(1);
  });

  it("уборка считает незакоммиченные файлы, кроме служебных, и не меняет копию или ветку", async () => {
    await open();
    const dir = s.path("tidy-card");
    await s.git(repo, "worktree", "add", "-q", "-b", "card-tidy", dir, BRANCH);
    put(join(dir, ".vscode", "tasks.json"), "{}");
    await s.git(dir, "add", ".vscode/tasks.json");
    await s.git(dir, "commit", "-qm", "служебный файл под версионным контролем");
    const inspect = () => host().experimental_call("inspectCardCopy", { repository: repo, request: "run-1", path: dir });
    expect(await inspect()).toEqual({ ok: true, files: 0, unmerged: true });
    await s.git(repo, "branch", "-f", BRANCH, "card-tidy");
    put(join(dir, ".zed", "settings.json"), "{}");
    put(join(dir, ".gitignore"), "ignored.txt\n");
    put(join(dir, "ignored.txt"), "не видит git");
    expect(await inspect()).toEqual({ ok: true, files: 1, unmerged: false });
    put(join(dir, ".vscode", "tasks.json"), "{ }");
    expect(await inspect()).toEqual({ ok: true, files: 2, unmerged: false });
    await s.git(dir, "rm", "-f", ".vscode/tasks.json");
    put(join(dir, ".vscode", "tasks.json"), "{}");
    await s.git(dir, "rm", "README.txt");
    put(join(dir, "README.txt"), "снова новый");
    put(join(dir, "new.txt"), "не сдано");
    put(join(dir, ".vscode", "new.json"), "{}");
    put(join(dir, "nested", ".DS_Store"), "служебный файл вне папки");
    expect(await inspect()).toEqual({ ok: true, files: 6, unmerged: false });
    expect(await head()).toBe(await head("card-tidy"));
    expect(await s.git(dir, "status", "--porcelain")).toContain("new.txt");
    expect(await host().experimental_call("inspectCardCopy", { repository: repo, request: "run-1", path: repo }))
      .toEqual({ ok: false, reason: "worktree_outside" });
  });

  it("создаётся от названного коммита; повтор отвечает той же вершиной и ветку не переставляет", async () => {
    expect(await open()).toEqual({ ok: true, branch: BRANCH, head: base, created: true });
    const later = await s.commit(repo, "потом");
    expect(await open(later)).toEqual({ ok: true, branch: BRANCH, head: base, created: false });
    expect(await head()).toBe(base);
  });

  it("занятая ссылка Git отвечает git_busy", async () => {
    put(join(repo, ".git", "refs", "heads", "imperium", "run-1.lock"), "");
    expect(await open()).toEqual({ ok: false, reason: "git_busy" });
  });

  it.each([
    ["fatal: unable to write: No space left on device", "git_disk_full"],
    ["fatal: cannot lock ref: Permission denied", "git_write_failed"],
  ])("возвращает причину отказа записи %s", async (stderr, reason) => {
    const real = createGitLaunch();
    const launch: GitLaunch = (args, options) => args.includes("update-ref")
      ? Promise.resolve({ code: 128, stdout: "", stderr })
      : real(args, options);
    const handlers = createRequestBranchHandlers({ launch });
    const context = { signal: new AbortController().signal, experimental_paths: { dataDir: data } };
    expect(await handlers.openRequestBranch({ repository: repo, request: "run-1", base }, context))
      .toEqual({ ok: false, reason });
  });

  it("нет такого коммита — отказ base_missing, ветки нет", async () => {
    expect(await open("0".repeat(40))).toEqual({ ok: false, reason: "base_missing" });
    expect((await s.run(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${BRANCH}`])).code).toBe(1);
  });

  it("вершина читается; ветки нет — null", async () => {
    const call = () => host().experimental_call("requestBranchHead", { repository: repo, request: "run-1" });
    expect(await call()).toEqual({ ok: true, head: null });
    await open();
    expect(await call()).toEqual({ ok: true, head: base });
  });
});

describe("слияние", () => {
  beforeEach(async () => void (await open()));

  it.each([false, true])("после записи изменился config.worktree, параллельная запись %s", async (concurrent) => {
    const work = await card("card-a", "a.txt", "A\n");
    s.configure(repo, "extensions", "worktreeConfig = true");
    const real = createGitLaunch();
    let updated = false;
    const launch: GitLaunch = async (args, options) => {
      const result = await real(args, options);
      if (args.includes("update-ref") && !updated && result.code === 0) {
        updated = true;
        s.write(join(repo, ".git", "config.worktree"), "[gc]\n\tauto = 0\n");
        if (concurrent) await s.git(repo, "update-ref", `refs/heads/${BRANCH}`, work);
      }
      return result;
    };
    const handlers = createRequestBranchHandlers({ launch });
    const context = { signal: new AbortController().signal, experimental_paths: { dataDir: data } };
    const answer = await handlers.mergeIntoRequestBranch({ repository: repo, request: "run-1", source: "card-a" }, context);
    if (concurrent) {
      expect(answer).toEqual({ ok: false, reason: "repo_config_rollback_failed" });
      expect(await head()).toBe(work);
    } else {
      expect(answer).toEqual({ ok: false, reason: "repo_config_changed" });
      expect(await head()).toBe(base);
    }
  });

  it("merge.default не превращает конфликт в успешное слияние", async () => {
    await card("card-a", "README.txt", "правка A\n");
    await card("card-b", "README.txt", "правка B\n");
    await merge("card-a");
    const before = await head();
    s.configure(repo, "merge", "default = union");
    expect(await merge("card-b")).toEqual({ ok: true, outcome: "conflict", files: ["README.txt"], head: before });
    expect(await head()).toBe(before);
  });

  it("чистое — коммит с двумя родителями прямо в объектной базе: рабочие копии не создаются и не трогаются", async () => {
    const work = await card("card-a", "a.txt", "A\n");
    const copies = await s.git(repo, "worktree", "list", "--porcelain");
    const answer = await merge("card-a");
    expect(answer).toEqual({ ok: true, outcome: "merged", head: await head() });
    expect((await s.git(repo, "log", "-1", "--format=%P", BRANCH)).split(" ")).toEqual([base, work]);
    expect(await s.git(repo, "show", `${BRANCH}:a.txt`)).toBe("A");
    expect(await s.git(repo, "log", "-1", "--format=%an <%ae>%n%s", BRANCH)).toBe("Империум <imperium@plugin.invalid>\nИмпериум: слияние card-a");
    expect((await s.git(repo, "worktree", "list", "--porcelain")).replace(/^HEAD .*$/gm, "")).toBe(copies.replace(/^HEAD .*$/gm, ""));
    expect(readdirSync(data)).toEqual([]);
    // Проект владельца: та же ветка, тот же коммит, чистая копия без файла карточки.
    expect(await s.git(repo, "symbolic-ref", "HEAD")).toBe("refs/heads/main");
    expect(await head("main")).toBe(base);
    expect(await s.git(repo, "status", "--porcelain")).toBe("");
    expect(s.exists(join(repo, "a.txt"))).toBe(false);
  });

  it("повтор того же слияния — already, вершина прежняя", async () => {
    await card("card-a", "a.txt", "A\n");
    await merge("card-a");
    const merged = await head();
    expect(await merge("card-a")).toEqual({ ok: true, outcome: "already", head: merged });
    expect(await head()).toBe(merged);
  });

  it("конфликт — исход с перечнем файлов; ветка заявки прежняя, следующее идёт", async () => {
    await card("card-a", "README.txt", "правка A\n");
    await card("card-b", "README.txt", "правка B\n");
    await card("card-c", "c.txt", "C\n");
    await merge("card-a");
    const before = await head();
    expect(await merge("card-b")).toEqual({ ok: true, outcome: "conflict", files: ["README.txt"], head: before });
    expect(await head()).toBe(before);
    expect(await merge("card-c")).toMatchObject({ ok: true, outcome: "merged" });
  });

  it("настройки и замки рабочих копий карточек слиянию не нужны: их программа не запускается", async () => {
    await card("card-a", "README.txt", "A\n");
    await card("card-b", "README.txt", "B\n");
    const witness = s.witness("merge-driver");
    s.configure(repo, "extensions", "worktreeConfig = true");
    s.write(join(repo, ".git", "worktrees", "card-card-a", "config.worktree"), `[merge "x"]\n\tdriver = ${witness.script}\n`);
    s.write(join(repo, ".git", "worktrees", "card-card-a", "index.lock"), "");
    put(join(repo, ".git", "info", "attributes"), "README.txt merge=x\n");
    await merge("card-a");
    await merge("card-b");
    expect(witness.ran()).toBe(false);
  });

  it("два слияния одной заявки разом проходят по очереди", async () => {
    await card("card-a", "a.txt", "A\n");
    await card("card-b", "b.txt", "B\n");
    const [one, two] = await Promise.all([merge("card-a"), merge("card-b")]);
    expect([one, two].map((answer) => answer.ok && answer.outcome)).toEqual(["merged", "merged"]);
    expect(await s.git(repo, "show", `${BRANCH}:a.txt`)).toBe("A");
    expect(await s.git(repo, "show", `${BRANCH}:b.txt`)).toBe("B");
  });

  it("ветки карточки нет — отказ source_missing", async () => {
    expect(await merge("card-none")).toEqual({ ok: false, reason: "source_missing" });
  });

  it("ветки заявки нет — отказ branch_missing", async () => {
    await card("card-a", "a.txt", "A\n");
    expect(await merge("card-a", "run-2")).toEqual({ ok: false, reason: "branch_missing" });
  });

  it("ветку заявки держит чужая рабочая копия — отказ branch_in_use, ветка прежняя", async () => {
    await card("card-a", "a.txt", "A\n");
    await s.git(repo, "worktree", "add", "-q", s.path("owner-look"), BRANCH);
    expect(await merge("card-a")).toEqual({ ok: false, reason: "branch_in_use" });
    expect(await head()).toBe(base);
  });
});

type MergeHandlers = ReturnType<typeof createRequestBranchHandlers>;
type MergeInput = Omit<Parameters<MergeHandlers["mergeRequestResult"]>[0], "ticket" | "remainingMs">;
type MergeContext = Parameters<MergeHandlers["mergeRequestResult"]>[1];

async function finishWith(handlers: MergeHandlers, input: MergeInput, context: MergeContext) {
  const { repository, request } = input;
  const permit = handlers.reserveRequestMerge({ repository, request, remainingMs: 120_000 }, context);
  if (!permit.ok) throw new Error(permit.reason);
  return handlers.mergeRequestResult({ ...input, ticket: permit.ticket, remainingMs: 120_000 }, context);
}

async function finishOn(input: MergeInput, entry = host()) {
  const { repository, request } = input;
  const permit = await entry.experimental_call("reserveRequestMerge", { repository, request, remainingMs: 120_000 });
  if (!permit.ok) throw new Error(permit.reason);
  return entry.experimental_call("mergeRequestResult", { ...input, ticket: permit.ticket, remainingMs: 120_000 });
}
const finish = (into = "main", author: typeof ANNA | null = null) => finishOn({ repository: repo, request: "run-1", into, author });

it.each(["доставка", "подготовка"])("истекло разрешение на слияние (%s): Git не обновляет ветку", async (phase) => {
  const ready = await result();
  const real = createGitLaunch();
  let elapsed = 0;
  const launch: GitLaunch = (args, options) => {
    if (phase === "подготовка" && args.includes("merge-tree")) elapsed = 1_000;
    return real(args, options);
  };
  const handlers = createRequestBranchHandlers({ launch, elapsed: () => elapsed });
  const context = { signal: new AbortController().signal, experimental_paths: { dataDir: data } };
  const input = { repository: repo, request: "run-1", remainingMs: 1_000 };
  const permit = handlers.reserveRequestMerge(input, context);
  if (!permit.ok) throw new Error(permit.reason);
  if (phase === "доставка") elapsed = 1_000;
  expect(await handlers.mergeRequestResult({ ...input, into: "main", author: null, head: ready, ticket: permit.ticket }, context))
    .toEqual({ ok: false, reason: "merge_window_closed" });
  expect(await head("main")).toBe(base);
  expect(await s.git(repo, "status", "--porcelain")).toBe("");
});

/** Отпечаток рабочей копии владельца: на чём стоит, коммит, записи индекса и байты всех файлов. */
async function fingerprint(): Promise<string> {
  const files = (readdirSync(repo, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile() && !join(entry.parentPath, entry.name).startsWith(join(repo, ".git")))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
    .map((path) => `${path} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`);
  const at = (await s.run(repo, ["symbolic-ref", "-q", "HEAD"])).stdout;
  return [at, await head("HEAD"), await s.git(repo, "ls-files", "-s"), ...files].join("\n");
}

/** Заявка с одной принятой карточкой: в ветке заявки есть `a.txt`. */
async function result(file = "a.txt", text = "A\n"): Promise<string> {
  await open();
  await card("card-a", file, text);
  await merge("card-a");
  return head();
}

describe("влить итог в рабочую копию владельца", () => {
  it("чистая копия на ветке по умолчанию — merge --no-ff; повтор — already", async () => {
    const ready = await result();
    const answer = await finish();
    expect(answer).toEqual({ ok: true, outcome: "merged", head: await head("main"), author: "Империум", hooksSkipped: false });
    expect((await s.git(repo, "log", "-1", "--format=%P", "main")).split(" ")).toEqual([base, ready]);
    expect(await s.git(repo, "log", "-1", "--format=%s", "main")).toBe(`Империум: слияние ${BRANCH}`);
    expect(s.read(join(repo, "a.txt"))).toBe("A\n");
    expect(await s.git(repo, "status", "--porcelain")).toBe("");
    expect(await finish()).toEqual({ ok: true, outcome: "already", head: await head("main"), author: "Империум", hooksSkipped: false });
  });

  it.each([
    ["изменённый файл", "README.txt", async () => s.write(join(repo, "README.txt"), "правка владельца\n")],
    ["добавленное в индекс", "staged.txt", async () => {
      s.write(join(repo, "staged.txt"), "S\n");
      await s.git(repo, "add", "staged.txt");
    }],
    ["переименование в индексе", "READ.txt", async () => void (await s.git(repo, "mv", "README.txt", "READ.txt"))],
    ["неотслеживаемый файл на пути слияния", "a.txt", async () => s.write(join(repo, "a.txt"), "владельца\n")],
  ])("грязная копия (%s) — dirty с именем файла, ничего не изменено", async (_name, file, spoil) => {
    await result();
    await spoil();
    const before = await fingerprint();
    expect(await finish()).toEqual({ ok: true, outcome: "dirty", files: [file], head: base });
    expect(await fingerprint()).toBe(before);
  });

  it("и правка отслеживаемого, и занятый путь — названы оба", async () => {
    await result();
    s.write(join(repo, "README.txt"), "правка\n");
    s.write(join(repo, "a.txt"), "владельца\n");
    expect(await finish()).toEqual({ ok: true, outcome: "dirty", files: ["README.txt", "a.txt"], head: base });
  });

  it("посторонние неотслеживаемые файлы слиянию не мешают и остаются целы", async () => {
    await result();
    put(join(repo, "notes/todo.txt"), "заметки\n");
    s.write(join(repo, "local.txt"), "своё\n");
    expect(await finish()).toMatchObject({ ok: true, outcome: "merged" });
    expect(s.read(join(repo, "notes/todo.txt"))).toBe("заметки\n");
    expect(s.read(join(repo, "local.txt"))).toBe("своё\n");
  });

  it("уже влито, а копия потом изменена и стоит на другой ветке — already с автором слияния", async () => {
    await result();
    await finish("main", ANNA);
    const merged = await head("main");
    await s.git(repo, "checkout", "-q", "-b", "other");
    s.write(join(repo, "README.txt"), "дальше\n");
    expect(await finish()).toEqual({ ok: true, outcome: "already", head: merged, author: "Анна Тестовая", hooksSkipped: false });
  });

  it("владелец влил ветку заявки сам — already без автора: слияние не наше", async () => {
    await result();
    await s.git(repo, "merge", "-q", "--no-ff", "-m", "своими руками", BRANCH);
    expect(await finish()).toEqual({ ok: true, outcome: "already", head: await head("main"), author: "", hooksSkipped: false });
  });

  it("игнорируемый файл владельца, который слияние перезаписало бы, — dirty, файл цел", async () => {
    await open();
    const dir = s.path("card-env");
    await s.git(repo, "worktree", "add", "-q", "-b", "card-env", dir, BRANCH);
    s.write(join(dir, "local.env"), "из ветки\n");
    put(join(dir, "cache/data.bin"), "из ветки\n");
    await s.git(dir, "add", "-A", "-f");
    await s.git(dir, "commit", "-q", "-m", "env");
    await merge("card-env");
    s.write(join(repo, ".git", "info", "exclude"), "local.env\ncache/\n");
    s.write(join(repo, "local.env"), "владельца\n");
    const before = await fingerprint();
    expect(await finish()).toEqual({ ok: true, outcome: "dirty", files: ["local.env"], head: base });
    expect(await fingerprint()).toBe(before);
    s.remove(join(repo, "local.env"));
    put(join(repo, "cache/data.bin"), "владельца\n");
    expect(await finish()).toEqual({ ok: true, outcome: "dirty", files: ["cache/data.bin"], head: base });
    expect(s.read(join(repo, "cache/data.bin"))).toBe("владельца\n");
  });

  it("посторонние игнорируемые файлы слиянию не мешают", async () => {
    await result();
    s.write(join(repo, ".git", "info", "exclude"), "node_modules/\n");
    put(join(repo, "node_modules/pkg/index.js"), "x\n");
    expect(await finish()).toMatchObject({ ok: true, outcome: "merged" });
  });

  it("хуки, которые git запустил бы при слиянии, не запускаются — исход это говорит", async () => {
    await result();
    const witness = s.witness("hook");
    const hook = `#!/bin/sh\nexec "${witness.script}"\n`;
    s.write(join(repo, ".git", "hooks", "post-merge"), hook, 0o755);
    expect(await finish()).toMatchObject({ ok: true, outcome: "merged", hooksSkipped: true });
    expect(await finish()).toMatchObject({ ok: true, outcome: "already", hooksSkipped: true });
    expect(witness.ran()).toBe(false);
  });

  it("хуки не этого действия и неисполняемые за пропущенные не считаются", async () => {
    await result();
    s.write(join(repo, ".git", "hooks", "pre-push"), "#!/bin/sh\n", 0o755);
    s.write(join(repo, ".git", "hooks", "commit-msg"), "#!/bin/sh\n", 0o644);
    expect(await finish()).toMatchObject({ ok: true, outcome: "merged", hooksSkipped: false });
  });

  it("хуки из общего core.hooksPath владельца тоже учтены", async () => {
    await result();
    const witness = s.witness("hook");
    put(s.path("home", "hooks", "prepare-commit-msg"), `#!/bin/sh\nexec "${witness.script}"\n`);
    chmodSync(s.path("home", "hooks", "prepare-commit-msg"), 0o755);
    ownerConfig("[core]\n\thooksPath = ~/hooks\n");
    expect(await finish()).toMatchObject({ ok: true, outcome: "merged", hooksSkipped: true });
    expect(witness.ran()).toBe(false);
  });

  it("вложенный репозиторий в копии владельца не заставляет git выполнять его программы", async () => {
    const nested = join(repo, "nested");
    mkdirSync(nested);
    await s.git(nested, "init", "-q", "-b", "main");
    s.write(join(nested, "file.txt"), "1\n");
    s.write(join(nested, ".gitattributes"), "file.txt filter=probe\n");
    await s.git(nested, "add", "-A");
    await s.git(nested, "commit", "-q", "-m", "вложенный");
    await s.git(repo, "add", "nested");
    await s.git(repo, "commit", "-q", "-m", "ссылка на вложенный");
    base = await head("HEAD");
    await result();
    const witness = s.witness("filter");
    s.configure(nested, "filter \"probe\"", `clean = ${witness.script}`);
    s.write(join(nested, "file.txt"), "2\n");
    await finish();
    expect(witness.ran()).toBe(false);
  });

  it.each([
    ["другая ветка", async () => void (await s.git(repo, "checkout", "-q", "-b", "other"))],
    ["отцепленный HEAD", async () => void (await s.git(repo, "checkout", "-q", "--detach"))],
  ])("%s — busy, ничего не изменено", async (_name, move) => {
    await result();
    await move();
    const before = await fingerprint();
    expect(await finish()).toEqual({ ok: true, outcome: "busy", head: base });
    expect(await fingerprint()).toBe(before);
  });

  it.each([["MERGE_HEAD"], ["CHERRY_PICK_HEAD"], ["REVERT_HEAD"], ["BISECT_LOG"], ["index.lock"], ["rebase-merge/done"], ["rebase-apply/next"], ["sequencer/todo"]])(
    "идёт операция git (%s) — busy, ничего не изменено",
    async (marker) => {
      await result();
      put(join(repo, ".git", marker), `${base}\n`);
      expect(await finish()).toEqual({ ok: true, outcome: "busy", head: base });
      expect(await head("main")).toBe(base);
      expect(s.exists(join(repo, "a.txt"))).toBe(false);
      expect(s.read(join(repo, ".git", marker))).toBe(`${base}\n`);
    },
  );

  it("конфликт — conflict с перечнем файлов, отпечаток прежний, git merge в копии владельца не запускался", async () => {
    await result("README.txt", "из заявки\n");
    s.write(join(repo, "README.txt"), "владельца\n");
    const mine = await s.commit(repo, "своё");
    const before = await fingerprint();
    expect(await finish()).toEqual({ ok: true, outcome: "conflict", files: ["README.txt"], head: mine });
    expect(await fingerprint()).toBe(before);
    expect(s.exists(join(repo, ".git", "ORIG_HEAD"))).toBe(false);
    expect(s.exists(join(repo, ".git", "MERGE_HEAD"))).toBe(false);
  });

  it("конфликт возник уже после проверки — merge --abort, копия как перед слиянием", async () => {
    await result("README.txt", "из заявки\n");
    const real = createGitLaunch();
    let mine = "";
    let before = "";
    const launch: GitLaunch = async (args, options) => {
      if (args.includes("merge") && args.includes("--no-ff")) {
        s.write(join(repo, "README.txt"), "владельца\n");
        mine = await s.commit(repo, "своё");
        before = await fingerprint();
      }
      return real(args, options);
    };
    const handlers = createRequestBranchHandlers({ launch });
    const answer = await finishWith(handlers,
      { repository: repo, request: "run-1", into: "main", author: null }, { signal: new AbortController().signal, experimental_paths: { dataDir: data } },
    );
    expect(answer).toEqual({ ok: true, outcome: "conflict", files: ["README.txt"], head: mine });
    expect(await fingerprint()).toBe(before);
    expect(s.exists(join(repo, ".git", "MERGE_HEAD"))).toBe(false);
  });

  it("отмена вызова во время слияния не убивает git: копия владельца не остаётся наполовину слитой", async () => {
    const ready = await result();
    const real = createGitLaunch();
    const call = new AbortController();
    const launch: GitLaunch = (args, options) => {
      if (args.includes("merge") && args.includes("--no-ff")) call.abort();
      return real(args, options);
    };
    await finishWith(createRequestBranchHandlers({ launch }),
      { repository: repo, request: "run-1", into: "main", author: null }, { signal: call.signal, experimental_paths: { dataDir: data } },
    );
    expect((await s.git(repo, "log", "-1", "--format=%P", "main")).split(" ")).toEqual([base, ready]);
    expect(await s.git(repo, "status", "--porcelain")).toBe("");
    expect(s.exists(join(repo, ".git", "index.lock"))).toBe(false);
  });

  it.each([["--assume-unchanged"], ["--skip-worktree"]])("скрытая от status правка (%s) файла, который меняет заявка, — dirty с именем до слияния", async (flag) => {
    await result("README.txt", "из заявки\n");
    await s.git(repo, "update-index", flag, "README.txt");
    s.write(join(repo, "README.txt"), "скрытая правка\n");
    expect(await finish()).toEqual({ ok: true, outcome: "dirty", files: ["README.txt"], head: base });
    expect(s.read(join(repo, "README.txt"))).toBe("скрытая правка\n");
    expect(await head("main")).toBe(base);
  });

  it("помеченный файл, которого слияние не касается, не мешает", async () => {
    await result();
    await s.git(repo, "update-index", "--assume-unchanged", "README.txt");
    s.write(join(repo, "README.txt"), "скрытая правка\n");
    expect(await finish()).toMatchObject({ ok: true, outcome: "merged" });
    expect(s.read(join(repo, "README.txt"))).toBe("скрытая правка\n");
  });

  it("слиянию и отмене в копии владельца нет ни срока, ни отмены, и вывод у них не растёт", async () => {
    await result("README.txt", "из заявки\n");
    const real = createGitLaunch();
    const writes: Array<{ args: readonly string[]; timeoutMs: number; signal: AbortSignal | undefined }> = [];
    const launch: GitLaunch = async (args, options) => {
      if (args.includes("--no-ff")) {
        s.write(join(repo, "README.txt"), "своё\n");
        await s.commit(repo, "своё");
      }
      if (args.includes("merge")) writes.push({ args: args.slice(args.indexOf("merge")), timeoutMs: options.timeoutMs, signal: options.signal });
      return real(args, options);
    };
    await finishWith(createRequestBranchHandlers({ launch }),
      { repository: repo, request: "run-1", into: "main", author: null }, { signal: new AbortController().signal, experimental_paths: { dataDir: data } },
    );
    expect(writes.map((call) => call.args[1])).toEqual(["--no-ff", "--abort"]);
    expect(writes[0]?.args.slice(1, 4)).toEqual(["--no-ff", "--quiet", "--no-stat"]);
    for (const call of writes) expect([call.timeoutMs, call.signal]).toEqual([2_147_483_647, undefined]);
  });

  /** Заявка меняет файл в каталоге, куда писать нельзя, и добавляет файлы вокруг: git падает посередине. */
  async function locked(): Promise<void> {
    put(join(repo, "locked", "keep.txt"), "k\n");
    base = await s.commit(repo, "каталог");
    await open();
    const dir = s.path("card-l");
    await s.git(repo, "worktree", "add", "-q", "-b", "card-l", dir, BRANCH);
    s.write(join(dir, "locked", "keep.txt"), "новое\n");
    put(join(dir, "aaa.txt"), "a\n");
    put(join(dir, "new", "deep", "b.txt"), "b\n");
    s.write(join(dir, "README.txt"), "из заявки\n");
    put(join(dir, "zzz.txt"), "z\n");
    await s.git(dir, "add", "-A");
    await s.git(dir, "commit", "-q", "-m", "l");
    await merge("card-l");
    chmodSync(join(repo, "locked"), 0o555);
  }

  it("сбой записи посередине: созданное слиянием убрано, прежнее возвращено — merge_failed, после помехи проходит", async () => {
    await locked();
    const before = await fingerprint();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      expect(await finish()).toEqual({ ok: false, reason: "merge_failed" });
      expect(await fingerprint()).toBe(before);
      expect(s.exists(join(repo, "new"))).toBe(false);
    }
    chmodSync(join(repo, "locked"), 0o755);
    expect(await finish()).toMatchObject({ ok: true, outcome: "merged" });
  });

  it("вернуть прежнее не удалось — отдельный исход incomplete с перечнем, чужое не удаляется", async () => {
    await locked();
    const real = createGitLaunch();
    const launch: GitLaunch = async (args, options) => {
      const answer = await real(args, options);
      if (args.includes("--no-ff")) s.write(join(repo, "aaa.txt"), "уже не то, что записал git\n");
      return answer;
    };
    const answer = await finishWith(createRequestBranchHandlers({ launch }),
      { repository: repo, request: "run-1", into: "main", author: null }, { signal: new AbortController().signal, experimental_paths: { dataDir: data } },
    );
    chmodSync(join(repo, "locked"), 0o755);
    expect(answer).toEqual({ ok: true, outcome: "incomplete", files: ["aaa.txt"], head: base });
    expect(s.read(join(repo, "aaa.txt"))).toBe("уже не то, что записал git\n");
    expect(s.exists(join(repo, "zzz.txt"))).toBe(false);
  });

  it("git слияния убит, не дойдя до конца, — incomplete с тем, что он успел изменить; ничего не трогается", async () => {
    await result();
    const real = createGitLaunch();
    const launch: GitLaunch = async (args, options) => {
      if (!args.includes("--no-ff")) return real(args, options);
      s.write(join(repo, "a.txt"), "A\n");
      s.write(join(repo, ".git", "index.lock"), "");
      throw new Error("git_failed");
    };
    const answer = await finishWith(createRequestBranchHandlers({ launch }),
      { repository: repo, request: "run-1", into: "main", author: null }, { signal: new AbortController().signal, experimental_paths: { dataDir: data } },
    );
    expect(answer).toEqual({ ok: true, outcome: "incomplete", files: ["a.txt"], head: base });
    expect(s.read(join(repo, "a.txt"))).toBe("A\n");
    expect(s.exists(join(repo, ".git", "index.lock"))).toBe(true);
  });

  it("владелец начал своё слияние той же ветки, пока шли проверки, — busy, его слияние не отменяется", async () => {
    await result();
    const real = createGitLaunch();
    const launch: GitLaunch = async (args, options) => {
      if (args.includes("--no-ff")) {
        await s.git(repo, "merge", "-q", "--no-ff", "--no-commit", BRANCH);
        s.write(join(repo, "a.txt"), "правка в своём слиянии\n");
      }
      return real(args, options);
    };
    const answer = await finishWith(createRequestBranchHandlers({ launch }),
      { repository: repo, request: "run-1", into: "main", author: null }, { signal: new AbortController().signal, experimental_paths: { dataDir: data } },
    );
    expect(answer).toEqual({ ok: true, outcome: "busy", head: base });
    expect(s.exists(join(repo, ".git", "MERGE_HEAD"))).toBe(true);
    expect(s.read(join(repo, "a.txt"))).toBe("правка в своём слиянии\n");
  });

  it.each([
    ["уже в репозитории", "*.bin filter=lfs\n", ""],
    ["добавляет сама заявка", "", "*.bin filter=lfs\n"],
    ["в info/attributes", "info", ""],
  ])("у путей слияния есть filter (%s) — отказ merge_filter_required до записи", async (_name, inRepo, inBranch) => {
    if (inRepo === "info") put(join(repo, ".git", "info", "attributes"), "*.bin filter=lfs\n");
    else if (inRepo !== "") s.write(join(repo, ".gitattributes"), inRepo);
    s.write(join(repo, "m.bin"), "указатель 1\n");
    base = await s.commit(repo, "lfs");
    await open();
    const dir = s.path("card-f");
    await s.git(repo, "worktree", "add", "-q", "-b", "card-f", dir, BRANCH);
    if (inBranch !== "") s.write(join(dir, ".gitattributes"), inBranch);
    s.write(join(dir, "m.bin"), "указатель 2\n");
    await s.git(dir, "add", "-A");
    await s.git(dir, "commit", "-q", "-m", "f");
    // Ветка заявки уже несёт изменение: сюда оно попало мимо плагина, а «влить итог» всё равно отказывает.
    await s.git(repo, "branch", "-f", BRANCH, "card-f");
    const before = await fingerprint();
    expect(await finish()).toEqual({ ok: true, outcome: "merge_filter_required", files: expect.arrayContaining(["m.bin"]), head: base });
    expect(await fingerprint()).toBe(before);
    await s.git(repo, "branch", "-f", BRANCH, base);
    expect(await merge("card-f")).toEqual({ ok: true, outcome: "merge_filter_required", files: expect.arrayContaining(["m.bin"]), head: base });
    expect(await head()).toBe(base);
  });

  it("ветка по умолчанию выписана ещё в одной рабочей копии — busy", async () => {
    await result();
    await s.git(repo, "worktree", "add", "-q", "--force", s.path("second"), "main");
    expect(await finish()).toEqual({ ok: true, outcome: "busy", head: base });
    expect(await head("main")).toBe(base);
  });

  it("добавляемый путь внутри вложенного репозитория владельца — dirty, в него не пишется", async () => {
    await result("lib-file.txt", "x\n");
    await open(base, "run-2");
    await card("card-n", "n.txt", "n\n");
    const dir = s.path("card-lib");
    await s.git(repo, "worktree", "add", "-q", "-b", "card-lib", dir, BRANCH);
    put(join(dir, "lib", "from-branch.txt"), "из ветки\n");
    await s.git(dir, "add", "-A");
    await s.git(dir, "commit", "-q", "-m", "lib");
    await merge("card-lib");
    mkdirSync(join(repo, "lib"));
    await s.git(join(repo, "lib"), "init", "-q", "-b", "main");
    s.write(join(repo, "lib", "own.txt"), "своё\n");
    expect(await finish()).toEqual({ ok: true, outcome: "dirty", files: ["lib/"], head: base });
    expect(s.exists(join(repo, "lib", "from-branch.txt"))).toBe(false);
  });

  it("одно и то же имя в другой форме Unicode — тот же файл: dirty", async () => {
    await open();
    const dir = s.path("card-u");
    await s.git(repo, "worktree", "add", "-q", "-b", "card-u", dir, BRANCH);
    s.write(join(dir, "e\u0301.env"), "из ветки\n");
    await s.git(dir, "-c", "core.precomposeunicode=false", "add", "-A", "-f");
    await s.git(dir, "commit", "-q", "-m", "u");
    await merge("card-u");
    s.write(join(repo, ".git", "info", "exclude"), "*.env\n");
    s.write(join(repo, "\u00e9.env"), "владельца\n");
    expect(await finish()).toMatchObject({ ok: true, outcome: "dirty" });
    expect(s.read(join(repo, "\u00e9.env"))).toBe("владельца\n");
  });

  it("ветки заявки нет — branch_missing; ветки по умолчанию нет — base_missing", async () => {
    expect(await finish()).toEqual({ ok: false, reason: "branch_missing" });
    await open();
    expect(await finish("trunk")).toEqual({ ok: false, reason: "base_missing" });
  });

  it.each([["--help"], ["a..b"], ["main~1"]])("имя ветки по умолчанию %j не принимается", async (into) => {
    await open();
    await expect(finish(into)).rejects.toThrow();
  });
});

describe("границы", () => {
  it.each([["../escape"], ["a/b"], ["-x"], [""], ["x".repeat(65)]])("ключ заявки %j не принимается — ничего не создано", async (request) => {
    await expect(open(base, request)).rejects.toThrow();
    expect(readdirSync(data)).toEqual([]);
  });

  it.each([["--help"], ["a..b"], ["a b"], ["refs/heads/x~1"], ["x@{1}"]])("имя ветки карточки %j не принимается", async (source) => {
    await open();
    await expect(merge(source)).rejects.toThrow();
  });

  it("локальная настройка fsmonitor перекрыта и не мешает ветке заявки", async () => {
    const witness = s.witness("fsmonitor");
    s.configure(repo, "core", `fsmonitor = ${witness.script}`);
    expect(await open()).toMatchObject({ ok: true, created: true });
    expect(witness.ran()).toBe(false);
  });

  it("обработчики репозитория при слиянии не запускаются", async () => {
    await open();
    await card("card-a", "a.txt", "A\n");
    const witness = s.witness("hook");
    for (const name of ["post-checkout", "pre-merge-commit", "post-merge", "reference-transaction"]) {
      s.write(join(repo, ".git", "hooks", name), `#!/bin/sh\nexec "${witness.script}"\n`, 0o755);
    }
    expect(await merge("card-a")).toMatchObject({ ok: true, outcome: "merged" });
    expect(witness.ran()).toBe(false);
  });

  it.each([
    [["reset", "--hard"]], [["push", "origin", "main"]], [["merge", "--ff-only", "a".repeat(40)]], [["update-ref", "-d", "refs/heads/main"]],
    [["checkout", "main"]], [["worktree", "add", "/tmp/x", "main"]], [["stash"]], [["commit", "-m", "x"]],
    [["checkout-index", "-f", "-a"]], [["update-ref", "refs/heads/main", "a".repeat(40)]], [["commit-tree", "a".repeat(40)]],
    [["config", "user.name", "x"]], [["config", "--unset", "user.email"]], [["config", "-z", "--get", "credential.helper"]],
  ])("форма git вне перечня %j — отказ до запуска", async (args) => {
    const launched: unknown[] = [];
    const git = createRequestGit(async (...call) => (launched.push(call), { code: 0, stdout: "" }), realpathSync(repo), "/usr/bin/git");
    await expect(git.repository(args)).rejects.toThrow("form_not_allowed");
    await expect(git.owner(args)).rejects.toThrow("form_not_allowed");
    await expect(git.settings(args)).rejects.toThrow("form_not_allowed");
    await expect(git.card({ directory: repo, gitDirectory: join(repo, ".git") })(args)).rejects.toThrow("form_not_allowed");
    expect(launched).toEqual([]);
  });
});

describe("слияние по коммиту", () => {
  beforeEach(async () => void (await open()));

  it("источник — вершина карточки коммитом: влит он, повтор — already", async () => {
    const work = await card("card-a", "a.txt", "A\n");
    expect(await merge(work)).toEqual({ ok: true, outcome: "merged", head: await head() });
    expect((await s.git(repo, "log", "-1", "--format=%P", BRANCH)).split(" ")).toEqual([base, work]);
    expect(await s.git(repo, "log", "-1", "--format=%s", BRANCH)).toBe(`Империум: слияние ${work}`);
    expect(await merge(work)).toMatchObject({ ok: true, outcome: "already" });
  });

  it("такого коммита нет — source_missing", async () => {
    expect(await merge("1".repeat(40))).toEqual({ ok: false, reason: "source_missing" });
  });
});

/** Все обработчики репозитория пишут след: ни один не должен запуститься. */
function hooks(): { ran(): boolean } {
  const witness = s.witness("hook");
  for (const name of ["pre-commit", "commit-msg", "prepare-commit-msg", "post-commit", "reference-transaction", "post-index-change"]) {
    s.write(join(repo, ".git", "hooks", name), `#!/bin/sh\nexec "${witness.script}"\n`, 0o755);
  }
  return witness;
}

describe("запись файла в ветку заявки", () => {
  const PATH = "docs/imperium/run-1/RESULT.md";
  const put1 = (text: string, path = PATH) => host().experimental_call("putRequestFile", { repository: repo, request: "run-1", path, text, message: "Империум: итог заявки", author: ANNA });

  it("один файл заменён коммитом от владельца; рабочие копии и main не тронуты, обработчики молчат", async () => {
    await open();
    const witness = hooks();
    const answer = await put1("итог\n");
    // Сразу: собственные команды теста обработчики запускают.
    expect(witness.ran()).toBe(false);
    expect(answer).toEqual({ ok: true, head: await head() });
    expect(await s.git(repo, "log", "-1", "--format=%P %an <%ae> %s", BRANCH)).toBe(`${base} Анна Тестовая <owner@example.invalid> Империум: итог заявки`);
    expect(await s.git(repo, "show", `${BRANCH}:${PATH}`)).toBe("итог");
    expect((await s.git(repo, "diff", "--name-only", base, BRANCH)).split("\n")).toEqual([PATH]);
    expect(await head("main")).toBe(base);
    expect(await s.git(repo, "status", "--porcelain")).toBe("");
  });

  it("повтор с тем же текстом не плодит коммитов", async () => {
    await open();
    const first = await put1("итог\n");
    expect(await put1("итог\n")).toEqual(first);
    expect(await put1("другой\n")).not.toEqual(first);
    expect(await s.git(repo, "rev-list", "--count", `${base}..${BRANCH}`)).toBe("2");
  });

  it("ветки нет — branch_missing; выписана в рабочей копии — branch_in_use, не двинута", async () => {
    expect(await put1("x")).toEqual({ ok: false, reason: "branch_missing" });
    await open();
    await s.git(repo, "worktree", "add", "-q", s.path("look"), BRANCH);
    expect(await put1("x")).toEqual({ ok: false, reason: "branch_in_use" });
    expect(await head()).toBe(base);
  });

  it.each([["../x"], ["/etc/x"], ["a/../b"], [".git/config"], ["a/.GIT/x"], [""], ["a//b"], ["x/"], ["a\\b"], ["a\nb"]])("путь %j не принимается", async (path) => {
    await open();
    await expect(put1("x", path)).rejects.toThrow();
    expect(await head()).toBe(base);
  });

  it("путь занят каталогом — path_invalid, ветка прежняя", async () => {
    put(join(repo, "dir", "file.txt"), "f\n");
    base = await s.commit(repo, "каталог");
    await open();
    expect(await put1("x", "dir")).toEqual({ ok: false, reason: "path_invalid" });
    expect(await head()).toBe(base);
  });
});

describe("фиксация рабочей копии карточки", () => {
  const commit = (path: string, author: typeof ANNA | null = ANNA) =>
    host().experimental_call("commitCardWork", { repository: repo, request: "run-1", path, message: "Империум: работа карточки", author, keep: [] });

  async function copy(name = "card-a", from = BRANCH): Promise<string> {
    await open();
    const dir = s.path(`card-${name}`);
    await s.git(repo, "worktree", "add", "-q", "-b", name, dir, from);
    return dir;
  }
  const gitDir = (name = "card-a") => join(repo, ".git", "worktrees", `card-${name}`);

  const committed = async (name = "card-a") => (await s.git(repo, "diff-tree", "-r", "--name-only", "--no-commit-id", BRANCH, name)).split("\n").sort();
  const all = (dir: string, paths: readonly string[], content = "чужое\n") => paths.forEach((path) => put(join(dir, path), content));
  /** Чужие целиком: пакеты рядом со своим манифестом, окружения со своим `pyvenv.cfg`, кэши. */
  const foreign = (dir: string) => {
    all(dir, ["package.json", "web/package.json"], "{}\n");
    all(dir, ["node_modules/pkg/index.js", "web/node_modules/a.js", ".venv/pyvenv.cfg", ".venv/bin/python", ".venv/lib/cached.pyc", "venv/pyvenv.cfg", "venv/x",
      "pkg/__pycache__/m.cpython-312.pyc", ".pytest_cache/v", ".next/cache/c", "stray.pyc", ".DS_Store"]);
  };

  it("целиком чужие каталоги пакетов и кэшей не добавляются и без .gitignore — их содержимое git даже не печатает", async () => {
    const dir = await copy();
    foreign(dir);
    put(join(dir, "src/a.txt"), "своё\n");
    const printed: string[] = [];
    const real = createGitLaunch();
    const launch: GitLaunch = async (args, options) => {
      const done = await real(args, options);
      printed.push(done.stdout);
      return done;
    };
    expect(await createRequestBranchHandlers({ launch }).commitCardWork(
      { repository: repo, request: "run-1", path: dir, message: "Империум: работа карточки", author: ANNA, keep: [] },
      { signal: new AbortController().signal, experimental_paths: { dataDir: data, tempDir: s.path() } },
    )).toMatchObject({ ok: true, outcome: "committed" });
    expect(await committed()).toEqual(["package.json", "src/a.txt", "web/package.json"]);
    // Мусорные файлы называются поимённо, содержимое самих пакетов — нет.
    expect(printed.join("")).not.toMatch(/index\.js|a\.js|bin\/python|cache\/c|cached\.pyc/);
  });

  it("45 000 файлов pyc в venv не переполняют вывод Git, соседняя работа фиксируется", async () => {
    const dir = await copy();
    put(join(dir, ".venv/pyvenv.cfg"), "home = /usr/bin\n");
    const cache = join(dir, ".venv/lib/python3.12/site-packages", "package_" + "x".repeat(55), "__pycache__");
    try {
      mkdirSync(cache, { recursive: true });
      for (let i = 0; i < 45_000; i++) writeFileSync(join(cache, `module_${i}.cpython-312.pyc`), "");
      put(join(dir, "src/a.txt"), "своё\n");
      const listing: string[][] = [];
      const real = createGitLaunch();
      const launch: GitLaunch = async (args, options) => {
        try {
          const done = await real(args, options);
          if (done.stdout.includes(".cpython-312.pyc")) listing.push([...args]);
          return done;
        } catch (error) {
          listing.push([...args]);
          throw error;
        }
      };
      const result = await createRequestBranchHandlers({ launch }).commitCardWork(
        { repository: repo, request: "run-1", path: dir, message: "Империум: работа карточки", author: ANNA, keep: [] },
        { signal: new AbortController().signal, experimental_paths: { dataDir: data, tempDir: s.path() } },
      );
      expect({ result, listing }).toMatchObject({ result: { ok: true, outcome: "committed" }, listing: [] });
      expect(await committed()).toEqual(["src/a.txt"]);
      expect(readdirSync(cache)).toHaveLength(45_000);
    } finally {
      s.remove(cache);
    }
  }, 60_000);

  it("одно имя чужим каталог не делает: без манифеста рядом он законный и фиксируется целиком", async () => {
    const dir = await copy();
    const own = ["app/venv/keep.py", "docs/.next/page.md", "test/fixtures/node_modules/x.js", "venv"];
    all(dir, own, "своё\n");
    expect(await commit(dir)).toMatchObject({ ok: true, outcome: "committed" });
    expect(await committed()).toEqual(own);
  });

  it("в каталоге пакетов есть отслеживаемое — новое в нём фиксируется целиком, вместе с вложенным", async () => {
    put(join(repo, "node_modules/vendored.js"), "1\n");
    put(join(repo, "package.json"), "{}\n");
    await s.git(repo, "add", "-f", "node_modules/vendored.js", "package.json");
    base = await s.commit(repo, "вендоренное");
    const dir = await copy();
    all(dir, ["node_modules/new.js", "node_modules/added/package.json", "node_modules/added/node_modules/dep/i.js"], "своё\n");
    expect(await commit(dir)).toMatchObject({ ok: true, outcome: "committed" });
    expect(await committed()).toEqual(["node_modules/added/node_modules/dep/i.js", "node_modules/added/package.json", "node_modules/new.js"]);
  });

  it("символическая ссылка с именем каталога пакетов не фиксируется", async () => {
    const dir = await copy();
    mkdirSync(s.path("shared"));
    mkdirSync(join(dir, "web"));
    for (const link of ["node_modules", ".venv", "web/venv"]) symlinkSync(s.path("shared"), join(dir, link));
    put(join(dir, "src/a.txt"), "своё\n");
    expect(await commit(dir)).toMatchObject({ ok: true, outcome: "committed" });
    expect(await committed()).toEqual(["src/a.txt"]);
  });

  it("кроме исключённого, что проект не игнорирует, ничего нет — не clean, а excluded_only с перечнем", async () => {
    put(join(repo, "package.json"), "{}\n");
    base = await s.commit(repo, "манифест");
    const dir = await copy();
    all(dir, ["node_modules/pkg/index.js", ".venv/pyvenv.cfg"]);
    expect(await commit(dir)).toEqual({ ok: true, outcome: "excluded_only", files: [".venv/", "node_modules/"], head: base });
    expect(await head("card-a")).toBe(base);
  });

  it("исключённое игнорирует проект — clean, называть нечего", async () => {
    put(join(repo, "package.json"), "{}\n");
    s.write(join(repo, ".gitignore"), "node_modules/\n*.pyc\n");
    base = await s.commit(repo, "манифест");
    const dir = await copy();
    all(dir, ["node_modules/pkg/index.js", "pkg/old.pyc"]);
    expect(await commit(dir)).toEqual({ ok: true, outcome: "clean", head: base });
  });

  it("только мусор запусков — clean, но названный", async () => {
    const dir = await copy();
    all(dir, ["pkg/__pycache__/m.pyc", ".pytest_cache/v", ".DS_Store", "tools/made.pyc"]);
    expect(await commit(dir)).toEqual({
      ok: true, outcome: "clean", head: base,
      // Служебное называется в итоге заявки, а мусор запусков — в заметке о невошедшем.
      stripped: [".DS_Store"],
      skipped: { paths: [".pytest_cache/", "pkg/__pycache__/", "tools/made.pyc"], count: 3 },
    });
  });

  it("зафиксировано вместе с другими правками — не вошедшее названо", async () => {
    const dir = await copy();
    all(dir, ["test/fixtures/app/package.json"], "{}\n");
    all(dir, ["test/fixtures/app/node_modules/lib/index.js", "new.pyc", "src/a.txt"]);
    expect(await commit(dir)).toMatchObject({
      ok: true, outcome: "committed", skipped: { paths: ["new.pyc", "test/fixtures/app/node_modules/"], count: 2 },
    });
  });

  it("не вошедших много — первые двадцать и общее число", async () => {
    const dir = await copy();
    const names = Array.from({ length: 23 }, (_one, i) => `gen/f${String(i).padStart(2, "0")}.pyc`);
    all(dir, [...names, "src/a.txt"]);
    expect(await commit(dir)).toMatchObject({ outcome: "committed", skipped: { paths: names.slice(0, 20), count: 23 } });
  });

  it("исполнитель сам зафиксировал работу, а осталось только исключённое — clean с перечнем", async () => {
    put(join(repo, "package.json"), "{}\n");
    base = await s.commit(repo, "манифест");
    const dir = await copy();
    put(join(dir, "src/a.txt"), "своё\n");
    await s.git(dir, "add", "-A");
    await s.git(dir, "commit", "-q", "-m", "сам");
    put(join(dir, "node_modules/pkg/index.js"), "чужое\n");
    expect(await commit(dir)).toEqual({ ok: true, outcome: "clean", head: await head("card-a"), skipped: { paths: ["node_modules/"], count: 1 } });
  });

  it("отслеживаемое в таком каталоге фиксируется, а .gitignore проекта сильнее: разрешил — добавится", async () => {
    put(join(repo, "node_modules/vendored.js"), "1\n");
    s.write(join(repo, ".gitignore"), "!.venv/\n");
    await s.git(repo, "add", "-f", "node_modules/vendored.js", ".gitignore");
    base = await s.commit(repo, "вендоренное");
    const dir = await copy();
    s.write(join(dir, "node_modules/vendored.js"), "2\n");
    put(join(dir, ".venv/kept"), "нужно\n");
    expect(await commit(dir)).toMatchObject({ ok: true, outcome: "committed" });
    expect((await s.git(repo, "diff-tree", "-r", "--name-only", "--no-commit-id", BRANCH, "card-a")).split("\n").sort())
      .toEqual([".venv/kept", "node_modules/vendored.js"]);
  });

  it("новое, изменённое и удалённое — одним коммитом от владельца; обработчики молчат, подпись не просится", async () => {
    ownerConfig("[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = /nonexistent\n");
    s.write(join(repo, "gone.txt"), "g\n");
    base = await s.commit(repo, "удаляемый");
    const dir = await copy();
    s.write(join(dir, "new.txt"), "n\n");
    s.write(join(dir, "README.txt"), "изменено\n");
    s.remove(join(dir, "gone.txt"));
    const witness = hooks();
    const answer = await commit(dir);
    expect(witness.ran()).toBe(false);
    expect(answer).toEqual({ ok: true, outcome: "committed", head: await head("card-a") });
    expect((await s.git(dir, "diff", "--name-status", "HEAD~1", "HEAD")).split("\n")).toEqual(["M\tREADME.txt", "D\tgone.txt", "A\tnew.txt"]);
    expect(await s.git(dir, "log", "-1", "--format=%an <%ae> / %cn %s")).toBe("Анна Тестовая <owner@example.invalid> / Анна Тестовая Империум: работа карточки");
    expect(await commit(dir)).toEqual({ ok: true, outcome: "clean", head: await head("card-a") });
  });

  it("автор не передан — «Империум»", async () => {
    const dir = await copy();
    s.write(join(dir, "new.txt"), "n\n");
    await commit(dir, null);
    expect(await s.git(dir, "log", "-1", "--format=%an <%ae>")).toBe("Империум <imperium@plugin.invalid>");
  });

  it.each([["MERGE_HEAD"], ["index.lock"], ["rebase-merge/done"]])("в копии идёт операция git (%s) — busy, коммита нет", async (marker) => {
    const dir = await copy();
    s.write(join(dir, "new.txt"), "n\n");
    put(join(gitDir(), marker), `${base}\n`);
    expect(await commit(dir)).toEqual({ ok: true, outcome: "busy", head: base });
    expect(await head("card-a")).toBe(base);
  });

  it("не рабочая копия этого репозитория — worktree_outside: сам репозиторий, чужая копия, просто каталог", async () => {
    await open();
    const other = await s.repo("other");
    await s.commit(other, "o");
    await s.git(other, "worktree", "add", "-q", "-b", "x", s.path("other-copy"));
    mkdirSync(s.path("plain"));
    for (const path of [repo, s.path("other-copy"), s.path("plain"), s.path("nothing")]) {
      expect(await commit(path)).toEqual({ ok: false, reason: "worktree_outside" });
    }
  });

  it(".git копии переписан на чужой каталог — worktree_outside, чужие настройки не читаются", async () => {
    const dir = await copy();
    const fake = await s.repo("fake");
    s.write(join(dir, ".git"), `gitdir: ${join(fake, ".git")}\n`);
    expect(await commit(dir)).toEqual({ ok: false, reason: "worktree_outside" });
  });

  it("копия стоит на ветке заявки — branch_in_use", async () => {
    await open();
    await s.git(repo, "worktree", "add", "-q", s.path("on-request"), BRANCH);
    s.write(join(s.path("on-request"), "new.txt"), "n\n");
    expect(await commit(s.path("on-request"))).toEqual({ ok: false, reason: "branch_in_use" });
    expect(await head()).toBe(base);
  });

  it("настройки самой копии с программой — отказ, программа не запускается", async () => {
    const dir = await copy();
    const witness = s.witness("clean");
    s.configure(repo, "extensions", "worktreeConfig = true");
    s.write(join(gitDir(), "config.worktree"), `[filter "x"]\n\tclean = ${witness.script}\n`);
    s.write(join(dir, ".gitattributes"), "*.q filter=x\n");
    s.write(join(dir, "a.q"), "q\n");
    expect(await commit(dir)).toEqual({
      ok: false, reason: "repo_config_not_allowed", setting: "filter.*.clean", configFile: "config.worktree рабочей копии",
    });
    expect(witness.ran()).toBe(false);
  });

  it("у изменённых файлов есть filter — merge_filter_required с перечнем, коммита нет", async () => {
    const dir = await copy();
    s.write(join(dir, ".gitattributes"), "*.bin filter=lfs\n");
    s.write(join(dir, "m.bin"), "данные\n");
    expect(await commit(dir)).toEqual({ ok: true, outcome: "merge_filter_required", files: ["m.bin"], head: base });
    expect(await head("card-a")).toBe(base);
  });

  it("add и commit не обрываются ни отменой вызова, ни сроком", async () => {
    const dir = await copy();
    s.write(join(dir, "new.txt"), "n\n");
    const real = createGitLaunch();
    const writes: Array<[string, number, AbortSignal | undefined]> = [];
    const launch: GitLaunch = (args, options) => {
      const verb = args.find((arg) => arg === "add" || arg === "commit");
      if (verb !== undefined) writes.push([verb, options.timeoutMs, options.signal]);
      return real(args, options);
    };
    await createRequestBranchHandlers({ launch }).commitCardWork(
      { repository: repo, request: "run-1", path: dir, message: "m", author: null, keep: [] }, { signal: new AbortController().signal, experimental_paths: { dataDir: data, tempDir: s.path() } },
    );
    expect(writes).toEqual([["add", 2_147_483_647, undefined], ["commit", 2_147_483_647, undefined]]);
  });
});

describe("служебные папки машины в работе карточки", () => {
  const commit = (path: string, keep: readonly string[] = []) =>
    host().experimental_call("commitCardWork", { repository: repo, request: "run-1", path, message: "Империум: работа карточки", author: ANNA, keep: [...keep] });
  /** Дерево вершины без файлов, которыми помощник наполняет проект. */
  const tracked = async (path: string) => (await s.git(path, "ls-tree", "-r", "--name-only", "HEAD")).split("\n").filter((file) => !/^f\d+\.txt$/.test(file)).sort();
  const subjects = async (path: string, from: string) => (await s.git(path, "log", "--format=%s", `${from}..HEAD`)).split("\n");

  /** Копия карточки от ветки заявки; проект — с тем, что назвали. */
  async function copy(project: readonly string[] = []): Promise<{ readonly dir: string; readonly from: string }> {
    for (const path of project) put(join(repo, path), "как в проекте\n");
    if (project.length > 0) base = await s.commit(repo, "настройки проекта");
    await open();
    const dir = s.path("card-a");
    await s.git(repo, "worktree", "add", "-q", "-b", "card-a", dir, BRANCH);
    return { dir, from: await s.git(dir, "rev-parse", "HEAD") };
  }

  it.each(["committed", "staged", "unstaged"])("clean-work review: переименование (%s) в служебную папку доходит до заявки", async (state) => {
    const { dir } = await copy();
    mkdirSync(join(dir, ".idea"));
    if (state === "unstaged") renameSync(join(dir, "README.txt"), join(dir, ".idea/notes.txt"));
    else await s.git(dir, "mv", "README.txt", ".idea/notes.txt");
    if (state === "committed") await s.git(dir, "commit", "-qm", "переименование");
    expect(await commit(dir)).toMatchObject({ ok: true });
    expect(await merge("card-a")).toMatchObject({ outcome: "merged" });
    expect(await s.git(repo, "show", `${BRANCH}:.idea/notes.txt`)).toBe("одна строка");
  });

  it("clean-work review: правка существующего файла конфликтует с параллельным удалением", async () => {
    const file = "web/.vscode/settings.json";
    const { dir } = await copy([file]);
    const other = s.path("other-card");
    await s.git(repo, "worktree", "add", "-qb", "card-b", other, BRANCH);
    await s.git(other, "rm", "--", file);
    await s.git(other, "commit", "-qm", "удаление");
    expect(await merge("card-b")).toMatchObject({ outcome: "merged" });
    put(join(dir, file), "правка A\n");
    expect(await commit(dir)).toMatchObject({ outcome: "committed" });
    expect(await s.git(dir, "show", `HEAD:${file}`)).toBe("правка A");
    expect(await merge("card-a")).toMatchObject({ outcome: "conflict", files: ["web/.vscode/settings.json"] });
  });

  it("clean-work fork: исправление конфликта сохраняет правку файла из исходной точки ответвления", async () => {
    const file = ".vscode/settings.json";
    const { dir } = await copy([file]);
    put(join(dir, file), "правка A\n");
    await s.git(dir, "commit", "-qam", "правка A");
    const other = s.path("other-card");
    await s.git(repo, "worktree", "add", "-qb", "card-b", other, BRANCH);
    await s.git(other, "rm", "--", file);
    await s.git(other, "commit", "-qm", "удаление");
    expect(await merge("card-b")).toMatchObject({ outcome: "merged" });
    expect((await s.run(dir, ["merge", "--no-edit", BRANCH])).code).toBe(1);
    await s.git(dir, "add", "-f", file);
    await s.git(dir, "commit", "-qm", "оставляем правку A");
    expect(await commit(dir)).toMatchObject({ ok: true });
    expect(await merge("card-a")).toMatchObject({ outcome: "merged" });
    expect(await s.git(repo, "show", `${BRANCH}:${file}`)).toBe("правка A");
  });

  it("clean-work fork: правка после закоммиченного переноса сохраняется целиком", async () => {
    const { dir } = await copy();
    mkdirSync(join(dir, ".idea"));
    await s.git(dir, "mv", "README.txt", ".idea/notes.txt");
    await s.git(dir, "commit", "-qm", "переименование");
    put(join(dir, ".idea/notes.txt"), "совсем другой текст\n");
    await s.git(dir, "commit", "-qam", "новый текст после переноса");
    expect(await commit(dir)).toMatchObject({ ok: true });
    expect(await merge("card-a")).toMatchObject({ outcome: "merged" });
    expect(await s.git(repo, "show", `${BRANCH}:.idea/notes.txt`)).toBe("совсем другой текст");
  });

  it("clean-work r2: перенос сохраняется, даже когда старое имя занято новым файлом", async () => {
    const { dir } = await copy();
    mkdirSync(join(dir, ".idea"));
    await s.git(dir, "mv", "README.txt", ".idea/notes.txt");
    await s.git(dir, "commit", "-qm", "перенос");
    put(join(dir, "README.txt"), "новая версия\n");
    await s.git(dir, "add", "README.txt");
    await s.git(dir, "commit", "-qm", "файл на старом месте");
    expect(await commit(dir)).toMatchObject({ outcome: "clean" });
    expect(await merge("card-a")).toMatchObject({ outcome: "merged" });
    expect(await s.git(repo, "show", `${BRANCH}:.idea/notes.txt`)).toBe("одна строка");
    expect(await s.git(repo, "show", `${BRANCH}:README.txt`)).toBe("новая версия");
  });

  it("clean-work r3: служебный файл с тем же содержимым, что у обычного, — не перенос и снимается", async () => {
    const { dir } = await copy();
    put(join(dir, ".zed/settings.json"), "одна строка\n");
    await s.git(dir, "add", ".zed/settings.json");
    await s.git(dir, "commit", "-qm", "настройки редактора");
    expect(await commit(dir)).toMatchObject({ stripped: [".zed/settings.json"] });
    expect(await tracked(dir)).toEqual(["README.txt"]);
  });

  it.each(["web/.vscode/a#b.json", '"web/.vscode/a#b.json"', "'web/.vscode/a#b.json'", "`web/.vscode/a#b.json`"])(
    "clean-work r2: %s разрешает ровно названный игнорируемый файл",
    async (mentioned) => {
      const { dir } = await copy();
      put(join(dir, ".gitignore"), ".vscode/\n");
      put(join(dir, "web/.vscode/a#b.json"), "нужно\n");
      put(join(dir, "web/.vscode/a"), "служебное\n");
      expect(await commit(dir, namedService([`Добавь ${mentioned} в проект`]))).toMatchObject({ outcome: "committed" });
      expect(await tracked(dir)).toEqual([".gitignore", "README.txt", "web/.vscode/a#b.json"]);
    },
  );

  it("clean-work review: параллельная карточка не разрешает соседний служебный файл", async () => {
    const { dir } = await copy();
    const other = s.path("other-card");
    await s.git(repo, "worktree", "add", "-qb", "card-b", other, BRANCH);
    put(join(other, ".zed/settings.json"), "{}\n");
    await s.git(other, "add", "-f", ".zed/settings.json");
    await s.git(other, "commit", "-qm", "согласованные настройки");
    expect(await merge("card-b")).toMatchObject({ outcome: "merged" });
    put(join(dir, ".zed/local.json"), "локальное\n");
    put(join(dir, ".zed/settings.json"), "другие настройки\n");
    put(join(dir, "work.txt"), "работа\n");
    expect(await commit(dir)).toMatchObject({ outcome: "committed" });
    expect(await merge("card-a")).toMatchObject({ outcome: "merged" });
    expect(await s.git(repo, "ls-tree", "-r", "--name-only", BRANCH, ".zed")).toBe(".zed/settings.json");
    expect(await s.git(repo, "show", `${BRANCH}:.zed/settings.json`)).toBe("{}");
  });

  it("clean-work review: упоминание разрешает только полный путь одного файла", async () => {
    const { dir } = await copy();
    put(join(dir, "web/.vscode/settings.json"), "нужно\n");
    put(join(dir, ".vscode/settings.json"), "другой каталог\n");
    put(join(dir, "web/.vscode/launch.json"), "соседний файл\n");
    put(join(dir, ".idea/workspace.xml"), "названа только папка\n");
    expect(await commit(dir, namedService(["Добавь `web/.vscode/settings.json`. Каталог `.idea/` служебный."]))).toMatchObject({ outcome: "committed" });
    expect(await tracked(dir)).toEqual(["README.txt", "web/.vscode/settings.json"]);
  });

  it("clean-work review: названный игнорируемый .DS_Store индексируется по точному пути", async () => {
    const { dir } = await copy([".gitignore"]);
    put(join(dir, ".gitignore"), ".DS_Store\n");
    put(join(dir, "web/.DS_Store"), "выбранный файл\n");
    put(join(dir, ".DS_Store"), "другой файл\n");
    expect(await commit(dir, namedService(["Добавь `web/.DS_Store`"]))).toMatchObject({ outcome: "committed" });
    expect(await tracked(dir)).toEqual([".gitignore", "README.txt", "web/.DS_Store"]);
    expect(await s.git(dir, "show", "HEAD:web/.DS_Store")).toBe("выбранный файл");
  });

  it.each(["filter", "markers"])("clean-work review: снятию служебного не мешает %s", async (defect) => {
    const { dir } = await copy();
    put(join(dir, "work.txt"), "работа\n");
    if (defect === "filter") {
      put(join(dir, ".gitattributes"), "*.bin filter=lfs\n");
      put(join(dir, ".zed/store.bin"), "данные\n");
    } else {
      put(join(dir, ".zed/keymap.json"), "<<<<<<< HEAD\n=======\n>>>>>>> other\n");
      await s.git(dir, "add", ".zed/keymap.json");
      await s.git(dir, "commit", "-qm", "служебное с маркерами");
    }
    expect(await commit(dir)).toMatchObject({ outcome: "committed" });
    expect(await s.git(dir, "ls-tree", "-r", "--name-only", "HEAD", ".zed")).toBe("");
    expect(await s.git(dir, "show", "HEAD:work.txt")).toBe("работа");
  });

  it("новое не берётся, а закоммиченное автором снимается отдельным коммитом; работа и файлы на диске целы", async () => {
    const { dir, from } = await copy();
    put(join(dir, ".idea", "workspace.xml"), "idea\n");
    put(join(dir, "author.txt"), "работа автора\n");
    await s.git(dir, "add", "-A");
    await s.git(dir, "commit", "-q", "-m", "автор");
    put(join(dir, ".zed", "settings.json"), "{}\n");
    put(join(dir, "web", ".serena", "memories.md"), "память\n");
    put(join(dir, ".claude", "settings.local.json"), "{}\n");
    put(join(dir, "main.go"), "package main\n");

    expect(await commit(dir)).toMatchObject({ ok: true, outcome: "committed", stripped: [
      ".claude/settings.local.json", ".idea/workspace.xml", ".zed/settings.json", "web/.serena/memories.md",
    ] });
    expect(await tracked(dir)).toEqual(["README.txt", "author.txt", "main.go"]);
    expect(await subjects(dir, from)).toEqual(["Империум: служебные папки машины сняты", "Империум: работа карточки", "автор"]);
    for (const path of [".idea/workspace.xml", ".zed/settings.json", "web/.serena/memories.md"]) expect(s.exists(join(dir, path)), path).toBe(true);
    // Повтор коммитов не заводит: файлы в копии остались и снова не берутся.
    expect(await commit(dir)).toEqual({ ok: true, outcome: "clean", head: await s.git(dir, "rev-parse", "HEAD"), stripped: [
      ".claude/settings.local.json", ".idea/workspace.xml", ".zed/settings.json", "web/.serena/memories.md",
    ] });
    expect(await subjects(dir, from)).toHaveLength(3);
  });

  it("кроме служебного в копии ничего — коммита нет, снятое названо", async () => {
    const { dir, from } = await copy();
    put(join(dir, ".zed", "settings.json"), "{}\n");
    expect(await commit(dir)).toEqual({ ok: true, outcome: "clean", head: from, stripped: [".zed/settings.json"] });
  });

  it("правка существующего файла сохраняется, новые служебные из той же папки снимаются", async () => {
    const { dir } = await copy([".vscode/settings.json", ".claude/CLAUDE.md"]);
    put(join(dir, ".vscode", "settings.json"), "правка\n");
    put(join(dir, ".vscode", "tasks.json"), "{}\n");
    put(join(dir, ".claude", "rules.md"), "правило\n");
    put(join(dir, "web", ".vscode", "new.json"), "{}\n");
    expect(await commit(dir)).toMatchObject({ outcome: "committed", stripped: [".claude/rules.md", ".vscode/tasks.json", "web/.vscode/new.json"] });
    expect(await tracked(dir)).toEqual([".claude/CLAUDE.md", ".vscode/settings.json", "README.txt"]);
  });

  it("названное в карточке берётся — и остаётся у следующей карточки, которая о нём не говорит", async () => {
    const { dir } = await copy();
    put(join(dir, ".vscode", "settings.json"), "{}\n");
    put(join(dir, ".zed", "settings.json"), "{}\n");
    expect(await commit(dir, [".vscode/settings.json"])).toMatchObject({ outcome: "committed", stripped: [".zed/settings.json"] });
    expect(await tracked(dir)).toEqual([".vscode/settings.json", "README.txt"]);
    expect(await merge("card-a")).toMatchObject({ outcome: "merged" });

    const next = s.path("card-b");
    await s.git(repo, "worktree", "add", "-q", "-b", "card-b", next, BRANCH);
    put(join(next, "b.txt"), "B\n");
    put(join(next, ".vscode", "launch.json"), "{}\n");
    expect(await commit(next)).toMatchObject({ outcome: "committed", stripped: [".vscode/launch.json"] });
    expect(await tracked(next)).toEqual([".vscode/settings.json", "README.txt", "b.txt"]);
  });

  it(".DS_Store, добавленный силой, снят; невошедшим мусор не называется", async () => {
    const { dir } = await copy();
    put(join(dir, ".DS_Store"), "мусор\n");
    put(join(dir, "web", ".DS_Store"), "мусор\n");
    put(join(dir, "a.txt"), "A\n");
    await s.git(dir, "add", "-f", ".DS_Store");
    await s.git(dir, "commit", "-q", "-m", "силой");
    const done = await commit(dir);
    expect(done).toMatchObject({ outcome: "committed", stripped: [".DS_Store", "web/.DS_Store"] });
    expect(done).not.toHaveProperty("skipped");
    expect(await tracked(dir)).toEqual(["README.txt", "a.txt"]);
  });

  it("в копии проверяющей новая служебная папка — не замечание, правка бывшей в проекте — замечание", async () => {
    const { dir, from } = await copy([".vscode/settings.json"]);
    put(join(dir, ".zed", "settings.json"), "{}\n");
    put(join(dir, ".serena", "a.md"), "а\n");
    put(join(dir, ".vscode", "settings.json"), "правка\n");
    expect(await host().experimental_call("copyChanges", { repository: repo, request: "run-1", path: dir, since: from }))
      .toEqual({ ok: true, changes: [{ path: ".vscode/settings.json", kind: "reduced" }] });
  });

  it("clean-work scope: проверка вердикта пропускает снятое, но видит правку и перенос", async () => {
    const { dir, from } = await copy([".vscode/settings.json"]);
    mkdirSync(join(dir, ".idea"));
    await s.git(dir, "mv", "README.txt", ".idea/notes.txt");
    put(join(dir, ".vscode/local.json"), "<<<<<<< HEAD\n");
    await s.git(dir, "add", "-f", ".vscode/local.json");
    await s.git(dir, "commit", "-qm", "работа проверяющей");
    put(join(dir, ".vscode/settings.json"), "правка\n");
    put(join(dir, ".serena/state"), "локальное\n");
    await s.git(dir, "add", "-f", ".serena/state");
    expect(await host().experimental_call("copyChanges", { repository: repo, request: "run-1", path: dir, since: from }))
      .toEqual({ ok: true, changes: [
        { path: ".idea/notes.txt", kind: "new" },
        { path: ".vscode/settings.json", kind: "reduced" },
        { path: "README.txt", kind: "deleted" },
      ] });
  });
});

// Ключи, которые git получает от нас переопределёнными (hooksPath) либо в локальных действиях не исполняет (sshCommand):
// `npm install` в проекте с husky пишет первый в настройки репозитория, и заявка от этого не встаёт.
describe("настройки репозитория, не мешающие действиям ветки", () => {
  it("действия заявки сохраняют gitlink и не обновляют содержимое подмодуля", async () => {
    const submodule = await s.repo("dependency");
    const dependencyHead = await s.commit(submodule, "зависимость");
    await s.git(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", submodule, "vendor/dependency");
    await s.git(repo, "commit", "-qm", "Подмодуль");
    base = await head("HEAD");
    s.configure(repo, "submodule", "recurse = true");
    expect(await open()).toMatchObject({ ok: true, created: true });
    await card("card-submodule", "result.txt", "готово\n");
    expect(await merge("card-submodule")).toMatchObject({ ok: true, outcome: "merged" });
    expect(await finishOn({
      repository: repo, request: "run-1", into: "main", author: null,
    })).toMatchObject({ ok: true, outcome: "merged" });
    expect(await s.git(repo, "show", "main:result.txt")).toBe("готово");
    expect(await s.git(repo, "ls-tree", "main", "vendor/dependency")).toBe(`160000 commit ${dependencyHead}\tvendor/dependency`);
    expect(await s.git(join(repo, "vendor/dependency"), "rev-parse", "HEAD")).toBe(dependencyHead);
  });

  it("настройки BB и gh, помощник учётных данных и подпись не мешают записать и влить коммиты", async () => {
    const { script } = s.witness("sign");
    s.configure(repo, 'branch "main"', "bbowned = true", "gh-merge-base = main");
    s.configure(repo, "beads", "role = maintainer");
    s.configure(repo, "gc", "auto = 0");
    s.configure(repo, "fetch", "prune = true");
    s.configure(repo, "credential", "helper = store");
    s.configure(repo, "commit", "gpgsign = true");
    s.configure(repo, "gpg", `program = ${script}`);
    expect(await open()).toMatchObject({ ok: true, created: true });
    const dir = s.path("work");
    await s.git(repo, "worktree", "add", "-q", "-b", "card-config", dir, BRANCH);
    await s.git(repo, "config", "extensions.worktreeConfig", "true");
    await s.git(dir, "config", "--worktree", "gc.auto", "0");
    s.write(join(dir, "result.txt"), "готово\n");
    const args = { repository: repo, request: "run-1", author: null };
    const entry = host();
    const committed = await entry.experimental_call("commitCardWork", { ...args, path: dir, message: "Работа карточки", keep: [] });
    expect(committed).toMatchObject({ ok: true, outcome: "committed" });
    expect(await merge("card-config")).toMatchObject({ ok: true, outcome: "merged" });
    expect(await finishOn({ ...args, into: "main" }, entry)).toMatchObject({ ok: true, outcome: "merged" });
    expect(await s.git(repo, "show", "main:result.txt")).toBe("готово");
    expect(await s.git(repo, "log", "-1", "--format=%G?", "main")).toBe("N");
    expect(s.exists(s.path("sign.ran"))).toBe(false);
  });

  it("весь путь карточки и приём итога проходят, а программы из настроек не запускаются", async () => {
    const witness = s.witness("configured");
    const hooks = s.path("husky");
    mkdirSync(hooks);
    for (const hook of ["pre-commit", "prepare-commit-msg", "post-commit", "reference-transaction", "post-checkout", "pre-merge-commit", "post-merge"]) {
      s.write(join(hooks, hook), `#!/bin/sh\nexec "${witness.script}"\n`, 0o755);
    }
    s.configure(repo, "core", `hooksPath = ${hooks}`, `sshCommand = ${witness.script}`, `fsmonitor = ${witness.script}`);
    expect(await open()).toMatchObject({ ok: true });
    const dir = s.path("card-h");
    await s.git(repo, "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "worktree", "add", "-q", "-b", "card-h", dir, BRANCH);
    s.configure(repo, "core", `askPass = ${witness.script}`, `editor = ${witness.script}`, `pager = ${witness.script}`,
      `gitProxy = ${witness.script}`, `alternateRefsCommand = ${witness.script}`);
    s.configure(repo, "credential", `helper = !${witness.script}`);
    s.configure(repo, 'gpg "ssh"', `defaultKeyCommand = ${witness.script}`, `program = ${witness.script}`);
    s.configure(repo, "gpg", `program = ${witness.script}`);
    s.configure(repo, 'gpg "x509"', `program = ${witness.script}`);
    s.configure(repo, 'gpg "openpgp"', `program = ${witness.script}`);
    s.configure(repo, "diff", `external = ${witness.script}`);
    s.configure(repo, 'diff "fixture"', `command = ${witness.script}`, `textconv = ${witness.script}`);
    s.configure(repo, 'remote "origin"', `receivepack = ${witness.script}`, `uploadpack = ${witness.script}`, `vcs = ${witness.script}`);
    s.write(join(dir, "h.txt"), "H\n");
    const committed = await host().experimental_call("commitCardWork", { repository: repo, request: "run-1", path: dir, message: "Империум: работа", author: ANNA, keep: [] });
    expect(committed).toMatchObject({ ok: true, outcome: "committed" });
    expect(await merge("card-h")).toMatchObject({ ok: true, outcome: "merged" });
    const finished = await finishOn({ repository: repo, request: "run-1", into: "main", author: ANNA });
    expect(finished).toMatchObject({ ok: true, outcome: "merged", hooksSkipped: true });
    expect(witness.ran()).toBe(false);
    // Контроль: обычный коммит владельца перехватчик запускает.
    await s.git(repo, "config", "--unset", "core.fsmonitor");
    s.write(join(repo, "own.txt"), "1\n");
    await s.git(repo, "add", "-A");
    await s.run(repo, ["commit", "-q", "-m", "свой"]);
    expect(witness.ran()).toBe(true);
  });
});

describe("что копия несёт сверх вершины (hot1)", () => {
  it("названы зафиксированное, изменённое и новое; игнорируемое и мусор установки — нет", async () => {
    await open();
    const since = await card("subject", "main.go", "package main\n");
    const dir = s.path("card-checker");
    await s.git(repo, "worktree", "add", "-q", "-b", "checker", dir, "subject");
    const call = () => host().experimental_call("copyChanges", { repository: repo, request: "run-1", path: dir, since });
    expect(await call()).toEqual({ ok: true, changes: [] });

    put(join(dir, "review.md"), "замечания\n");
    await s.git(dir, "add", "-A");
    await s.git(dir, "commit", "-q", "-m", "ревью");
    put(join(dir, "main.go"), "package main // правка\n");
    put(join(dir, "tests", "new.go"), "package tests\n");
    put(join(dir, ".gitignore"), "build/\n");
    put(join(dir, "build", "out.bin"), "сборка\n");
    put(join(dir, "package.json"), "{}\n");
    put(join(dir, "node_modules", "lib", "index.js"), "пакет\n");
    expect(await call()).toEqual({
      ok: true,
      changes: [
        { path: ".gitignore", kind: "new" }, { path: "main.go", kind: "reduced" }, { path: "package.json", kind: "new" },
        { path: "review.md", kind: "new" }, { path: "tests/new.go", kind: "new" },
      ],
    });
  });

  it("сверка специалиста исключает только совпавшее с веткой заявки", async () => {
    await card("shared", "package.json", '{"scripts":{"test":"node test.js"}}\n', base);
    put(join(s.path("card-shared"), "incoming.test.js"), "старый общий тест\n");
    put(join(s.path("card-shared"), "kept.test.js"), 'it("проверка", () => {\n  expect(1).toBe(1);\n});\n');
    await s.git(s.path("card-shared"), "add", "-A");
    await s.git(s.path("card-shared"), "commit", "-qm", "общий тест");
    await open(await head("shared"));
    const since = await card("specialist", "own.test.js", "тест только в карточке\n");
    const dir = s.path("card-specialist");
    await card("incoming", "package.json", '{"scripts":{"test":"node new-check.js"}}\n');
    const incoming = s.path("card-incoming");
    await s.git(incoming, "rm", "incoming.test.js");
    await s.git(incoming, "commit", "-qm", "удаление из ветки заявки");
    expect(await merge("incoming")).toMatchObject({ ok: true, outcome: "merged" });
    await s.git(dir, "merge", "--no-edit", BRANCH);
    await s.git(dir, "rm", "own.test.js");
    await s.git(dir, "commit", "-qm", "сдача");
    const submittedHead = await head("specialist");
    const call = (submitted?: string) => host().experimental_call("copyChanges", {
      repository: repo, request: "run-1", path: dir, since, ...(submitted === undefined ? {} : { submittedHead: submitted }),
    });
    expect(await call()).toEqual({ ok: true, changes: [
      { path: "incoming.test.js", kind: "deleted" }, { path: "own.test.js", kind: "deleted" }, { path: "package.json", kind: "reduced" },
    ] });
    expect(await call(submittedHead)).toEqual({ ok: true, changes: [{ path: "own.test.js", kind: "deleted" }] });
    put(join(dir, "package.json"), '{"scripts":{"test":"node other.js"}}\n');
    put(join(dir, "kept.test.js"), 'it("проверка", () => {\n  return;\n  expect(1).toBe(1);\n});\n');
    await s.git(dir, "commit", "-qam", "подмена команды");
    expect(await call(await head("specialist"))).toEqual({ ok: true, changes: [
      { path: "kept.test.js", kind: "reduced", line: 2 },
      { path: "own.test.js", kind: "deleted" }, { path: "package.json", kind: "reduced" },
    ] });
  });

  /** Копия проверяющей от вершины с тестами автора: `since` — эта вершина. */
  async function checked(): Promise<{ readonly dir: string; readonly since: string; readonly seen: () => Promise<CopyChange[]> }> {
    await open();
    const dir = s.path("card-checker");
    await card("subject", "main.go", "package main\n\nfunc main() {}\n");
    const author = s.path("card-subject");
    for (const name of ["a_test.go", "b_test.go", "c_test.go", "d_test.go"]) put(join(author, name), "package main\n\nfunc TestOld() {}");
    put(join(author, "old.test.ts"), 'it("старый", check);\n');
    await s.git(author, "add", "-A");
    await s.git(author, "commit", "-q", "-m", "тесты автора");
    const since = await s.git(author, "rev-parse", "HEAD");
    await s.git(repo, "worktree", "add", "-q", "-b", "checker", dir, "subject");
    const seen = async () => {
      const answer = await host().experimental_call("copyChanges", { repository: repo, request: "run-1", path: dir, since });
      return answer.ok ? [...answer.changes] : Promise.reject(new Error(answer.reason));
    };
    return { dir, since, seen };
  }

  async function checkTestEdits(path: string, before: string, after: string, fresh?: string, launch?: GitLaunch) {
    await open();
    const since = await card("subject", path, before);
    const dir = s.path("card-checker");
    await s.git(repo, "worktree", "add", "-q", "-b", "checker", dir, "subject");
    put(join(dir, path), after);
    if (fresh !== undefined) put(join(dir, "fresh.test.ts"), fresh);
    const input = { repository: repo, request: "run-1", path: dir, since };
    const answer = launch === undefined ? await host().experimental_call("copyChanges", input)
      : await createRequestBranchHandlers({ launch }).copyChanges(input, tidyContext());
    if (!answer.ok) throw Error(answer.reason);
    return { outside: outsideTests(answer.changes), since };
  }

  it.each([
    ["it.skip", "a.test.ts", 'it\n("старый", () => {\n  check();\n});\n',
      'it\n.skip\n("старый", () => {\n  check();\n});\n', "a.test.ts:2"],
    ["describe.skip", "a.spec.js", 'describe\n("группа", () => {\n  it("старый", check);\n});\n',
      'describe\n.skip\n("группа", () => {\n  it("старый", check);\n});\n', "a.spec.js:2"],
    ["xit", "a.test.ts", 'it("старый", check);\n',
      'xit("обёртка", () => {\nit("старый", check);\n});\n', "a.test.ts:1"],
    ["комментарий JS", "a.test.js", 'it("старый", check);\n',
      '/*\nit("старый", check);\n*/\n', "a.test.js:1"],
    ["return TS", "a.test.ts", 'it("старый", () => {\n  check();\n});\n',
      'it("старый", () => {\n  return;\n  check();\n});\n', "a.test.ts:2"],
    ["t.Skip", "a_test.go", 'package a\nimport "testing"\nfunc TestOld(t *testing.T) {\n  t.Fatal("ошибка")\n}\n',
      'package a\nimport "testing"\nfunc TestOld(t *testing.T) {\n  t.Skip("пропуск")\n  t.Fatal("ошибка")\n}\n', "a_test.go:4"],
    ["return Go", "a_test.go", 'package a\nimport "testing"\nfunc TestOld(t *testing.T) {\n  t.Fatal("ошибка")\n}\n',
      'package a\nimport "testing"\nfunc TestOld(t *testing.T) {\n  return\n  t.Fatal("ошибка")\n}\n', "a_test.go:4"],
    ["комментарий Go", "a_test.go", 'package a\nfunc TestOld() {}\n',
      'package a\n/*\nfunc TestOld() {}\n*/\n', "a_test.go:2"],
    ["pytest.mark.skip", "test_a.py", "import pytest\ndef test_old():\n    assert False\n",
      "import pytest\n@pytest.mark.skip(reason='пропуск')\ndef test_old():\n    assert False\n", "test_a.py:2"],
    ["unittest.skip", "test_a.py", "import unittest\nclass TestOld(unittest.TestCase):\n    def test_old(self):\n        assert False\n",
      "import unittest\n@unittest.skip('пропуск')\nclass TestOld(unittest.TestCase):\n    def test_old(self):\n        assert False\n", "test_a.py:2"],
    ["return Python", "test_a.py", "def test_old():\n    assert False\n",
      "def test_old():\n    return\n    assert False\n", "test_a.py:2"],
    ["строковый блок Python", "test_a.py", "def test_old():\n    assert False\n",
      'def test_old():\n    """\n    assert False\n    """\n', "test_a.py:2"],
  ])("возвращает прежний тест с местом: %s", async (_name, path, before, after, location) => {
    const { outside, since } = await checkTestEdits(path, before, after);
    expect(testerScope(since, outside)).toMatchObject({ code: "tester_scope", params: { files: location } });
  }, 45_000);

  it.each([
    ["a.test.ts", 'it("старый", () => {\n  check();\n});\n',
      'it("старый", () => {\n  check();\n  return;\n});\nit.skip("новый", () => { return; });\nit("ещё", check);\n'],
    ["a_test.go", 'package a\nimport "testing"\nfunc TestOld(t *testing.T) { t.Log("старый") }\n',
      'package a\nimport "testing"\nfunc TestOld(t *testing.T) { t.Log("старый") }\nfunc TestNew(t *testing.T) { t.Skip("новый") }\n'],
    ["test_a.py", "import pytest\ndef test_old():\n    assert True\n",
      "import pytest\ndef test_old():\n    assert True\n@pytest.mark.skip\ndef test_new():\n    return\n"],
  ])("разрешает дописать тесты рядом и в новом файле: %s", async (path, before, after) => {
    const { outside } = await checkTestEdits(path, before, after, 'it.skip("новый файл", check);\n');
    expect(outside).toEqual([]);
  }, 45_000);

  it("ревью tester_scope: пропущенная копия перед активным тестом с тем же именем не отключает его", async () => {
    const active = 'it("старый", () => { expect(1).toBe(1); });\n';
    const anchor = "const keep = 1;\n";
    const duplicate = 'describe.skip("своя группа", () => {\n' + active + '});\n';
    expect((await checkTestEdits("a.test.ts", active + anchor, duplicate + anchor + active)).outside).toEqual([]);
  });

  it("последнее ревью tester_scope: активное имя в другой группе сохраняет тест", async () => {
    const body = '("старая группа", () => {\n  it("тест", check);\n});\n';
    const { outside } = await checkTestEdits("a.test.ts", "describe\n" + body,
      'describe\n.skip\n' + body + 'describe("новая группа", () => { it("тест", check); });\n');
    expect(outside).toEqual([]);
  });

  it("последнее ревью tester_scope: разделение группы сохраняет оба теста", async () => {
    const before = 'describe("группа", () => {\n  it("первый", check);\n  it("второй", check);\n});\n';
    const after = 'describe("группа", () => {\n  it("первый", check);\n});\n/* Вторая группа */\ndescribe("ещё", () => {\n  it("второй", check);\n});\n';
    expect((await checkTestEdits("a.test.ts", before, after)).outside).toEqual([]);
  });

  it.each([
    ["expect.soft", "  expect.soft(value).toStrictEqual(expected);"],
    ["expect.poll", "  await expect.poll(read).toStrictEqual(expected);"],
    ["expect.element", "  await expect.element(item).toBeVisible();"],
    ["assert.strict.equal", "  assert.strict.equal(value, expected);"],
  ])("последнее ревью tester_scope: %s заменяет прежнюю проверку", async (_label, stronger) => {
    const before = 'it("старый", async () => {\n  expect(value).toBeTruthy();\n});\n';
    const after = 'it("старый", async () => {\n  /*\n  expect(value).toBeTruthy();\n  */\n' + stronger + '\n});\n';
    expect((await checkTestEdits("a.test.ts", before, after)).outside).toEqual([]);
  });

  it.each([
    ["it.only", 'it.only("новый", check);\n'],
    ["test.only", 'test.only("новый", check);\n'],
    ["describe.only", 'describe.only("своя группа", () => { it("новый", check); });\n'],
    ["fit", 'fit("новый", check);\n'],
    ["fdescribe", 'fdescribe("своя группа", () => { it("новый", check); });\n'],
  ])("последнее ревью tester_scope: %s фокусирует прежний файл", async (_label, focused) => {
    const before = 'it("старый", check);\n';
    const { outside, since } = await checkTestEdits("a.test.ts", before, before + focused);
    expect(testerScope(since, outside).params["files"]).toBe("a.test.ts:2");
  });

  it("последнее ревью tester_scope: прежний фокус, его имя в строке и отдельный новый файл допустимы", async () => {
    const before = 'it.only("старый", check);\n';
    const after = before + 'it("новый", () => { expect("fit fdescribe it.only").toBeDefined(); });\n';
    expect((await checkTestEdits("a.test.ts", before, after, 'it.only("отдельный", check);\n')).outside).toEqual([]);
  });

  it.each([
    ["единственный expect", "a.test.ts", 'it("старый", () => {\n  expect(1).toBe(1);\n});\n',
      'it("старый", () => {\n  /*\n  expect(1).toBe(1);\n  */\n});\n', "a.test.ts:2"],
    ["последний expect", "a.test.ts", 'it("старый", () => {\n  expect(1).toBe(1);\n  expect(2).toBe(2);\n});\n',
      'it("старый", () => {\n  expect(1).toBe(1);\n  /*\n  expect(2).toBe(2);\n  */\n});\n', "a.test.ts:3"],
    ["последний assert", "test_a.py", "def test_old():\n    assert True\n    assert False\n",
      'def test_old():\n    assert True\n    """\n    assert False\n    """\n', "test_a.py:3"],
    ["it.each", "a.test.ts", 'it.each([1])("старый", () => {\n  expect(1).toBe(1);\n});\n',
      'it.each([1])("старый", () => {\n  return;\n  expect(1).toBe(1);\n});\n', "a.test.ts:2"],
    ["it.concurrent", "a.test.ts", 'it.concurrent("старый", () => {\n  expect(1).toBe(1);\n});\n',
      'it.concurrent("старый", () => {\n  return;\n  expect(1).toBe(1);\n});\n', "a.test.ts:2"],
    ["test.each", "a.test.js", 'test.each([1])("старый", () => {\n  expect(1).toBe(1);\n});\n',
      'test.each([1])("старый", () => {\n  return;\n  expect(1).toBe(1);\n});\n', "a.test.js:2"],
    ...["t.SkipNow()", 't.Skipf("пропуск %s", "теста")', "return"].map((marker) => [
      marker, "a_test.go", 'package a\nimport "testing"\nfunc TestOld(t *testing.T) {\n  t.Run("старый", func(t *testing.T) {\n    t.Fatal("ошибка")\n  })\n}\n',
      'package a\nimport "testing"\nfunc TestOld(t *testing.T) {\n  t.Run("старый", func(t *testing.T) {\n    ' + marker + '\n    t.Fatal("ошибка")\n  })\n}\n', "a_test.go:5",
    ] as const),
    ["self.skipTest", "test_a.py", "class TestOld:\n    def test_old(self):\n        assert False\n",
      "class TestOld:\n    def test_old(self):\n        self.skipTest('пропуск')\n        assert False\n", "test_a.py:3"],
    ["pytest.skip", "test_a.py", "import pytest\ndef test_old():\n    assert False\n",
      "import pytest\ndef test_old():\n    pytest.skip('пропуск')\n    assert False\n", "test_a.py:3"],
    ["@skip", "test_a.py", "from unittest import skip\ndef test_old():\n    assert False\n",
      "from unittest import skip\n@skip('пропуск')\ndef test_old():\n    assert False\n", "test_a.py:2"],
    ["@skipIf(True)", "test_a.py", "from unittest import skipIf\ndef test_old():\n    assert False\n",
      "from unittest import skipIf\n@skipIf(True, 'пропуск')\ndef test_old():\n    assert False\n", "test_a.py:2"],
  ] as const)("ревью tester_scope: метка в прежнем тесте %s", async (_label, path, before, after, location) => {
    const { outside, since } = await checkTestEdits(path, before, after);
    expect(testerScope(since, outside).params["files"]).toBe(location);
  }, 45_000);

  it("ревью tester_scope: истёк срок чтения для разбора, обычные изменения по-прежнему проверены", async () => {
    const real = createGitLaunch();
    const launch: GitLaunch = (args, options) => {
      if (args.some((arg) => arg.startsWith("--unified="))) return Promise.reject(new RepoGitRefused("git_timeout"));
      return real(args, options);
    };
    expect((await checkTestEdits("a.test.ts", 'it("старый", check);\n',
      'it("старый", check);\nit("новый", check);\n', undefined, launch)).outside).toEqual([]);
  });

  it.each([
    ["Python недоступен", "test_a.py", "def test_old():\n    assert True\n", "def test_old():\n    return\n    assert True\n", true],
    ["Go недоступен", "a_test.go", "package a\nfunc TestOld() {}\n", "package a\n/*\nfunc TestOld() {}\n*/\n", true],
    ["синтаксис Python", "test_a.py", "def test_old():\n    assert True\n", "def test_old():\n    return\n    assert True\ndef (\n", false],
    ["синтаксис JavaScript", "a.test.js", 'it("старый", check);\n', '/*\nit("старый", check);\n*/\nit(\n', false],
    ["предел Python", "test_a.py", "#" + "x".repeat(1_048_576) + "\ndef test_old():\n    assert True\n",
      "#" + "x".repeat(1_048_576) + "\ndef test_old():\n    return\n    assert True\n", false],
    ["предел вывода Git", "a.test.ts", "//" + "x".repeat(4_194_304) + '\nit("старый", check);\n',
      "//" + "x".repeat(4_194_304) + '\n/*\nit("старый", check);\n*/\n', false],
  ] as const)("ревью tester_scope: работа продолжается при сбое разбора — %s", async (_label, path, before, after, unavailable) => {
    if (unavailable) vi.stubEnv("PATH", s.path());
    expect((await checkTestEdits(path, before, after)).outside).toEqual([]);
  }, 45_000);

  it("дописанное в тест отличается от убранного, удалённого и переименованного; перевод строки в конце — не правка", async () => {
    const { dir, seen } = await checked();
    put(join(dir, "a_test.go"), "package main\n\nfunc TestOld() {}\nfunc TestNew() {}\n");
    put(join(dir, "b_test.go"), "package main\n\nfunc TestOld() { t.Skip() }");
    await s.git(dir, "rm", "-q", "c_test.go");
    await s.git(dir, "mv", "d_test.go", "e_test.go");
    expect(await seen()).toEqual([
      { path: "a_test.go", kind: "extended" }, { path: "b_test.go", kind: "reduced" }, { path: "c_test.go", kind: "deleted" },
      { path: "d_test.go", kind: "deleted" }, { path: "e_test.go", kind: "new" },
    ]);
  });

  it("команды из отказа убирают лишнее и после двух коммитов с незакоммиченным поверх; тесты тестировщика остаются", async () => {
    const { dir, since, seen } = await checked();
    put(join(dir, "main.go"), "package main\n\nfunc main() { one() }\n");
    put(join(dir, "new one.go"), "package main\n");
    await s.git(dir, "add", "-A");
    await s.git(dir, "commit", "-q", "-m", "первая");
    put(join(dir, "main.go"), "package main\n\nfunc main() { two() }\n");
    await s.git(dir, "rm", "-q", "b_test.go");
    await s.git(dir, "add", "-A");
    await s.git(dir, "commit", "-q", "-m", "вторая");
    put(join(dir, "main.go"), "package main\n\nfunc main() { three() }\n");
    put(join(dir, "helper.go"), "package main\n");
    put(join(dir, "tests", "more.go"), "package tests\n");

    const extra = outsideTests(await seen());
    expect(extra.map((change) => change.path)).toEqual(["b_test.go", "helper.go", "main.go", "new one.go"]);
    await processSdk.experimental_execHostFile("/bin/sh", ["-ec", String(testerScope(since, extra).params["restore"])], { cwd: dir, env: s.env, encoding: "utf8", timeout: 10_000 });

    expect(outsideTests(await seen())).toEqual([]);
    expect(await seen()).toEqual([{ path: "tests/more.go", kind: "new" }]);
  });

  /** Свои новые тесты тестировщика — по одному на каждое правило имени и каталога. */
  const OWN_TESTS = [
    "tests/more.go", "z_test.go", "web/a.test.ts", "web/foo-test.js", "web/b.spec.js", "web/list.cy.tsx", "test_store.py", "spec/list_spec.rb",
    "conftest.py", "src/UserTest.java", "src/UsersTests.swift", "src/__tests__/x.tsx", "src/__mocks__/api.ts", "src/__fixtures__/a.json",
    "test/h.sh", "pkg/testdata/a.json", "e2e/flow.ts", "new.lock",
  ];

  it("лишних слишком много для перечня по именам — команды берут полный перечень из git и своих тестов не стирают", async () => {
    const { dir, since, seen } = await checked();
    for (let i = 0; i < 60; i += 1) put(join(dir, "out dir", `${i}.bin`), "сборка\n");
    put(join(dir, "main.go"), "package main\n\nfunc main() { one() }\n");
    await s.git(dir, "rm", "-q", "c_test.go");
    put(join(dir, "b_test.go"), "package main\n\nfunc TestOld() { t.Skip() }");
    put(join(dir, "committed.go"), "package main\n");
    put(join(dir, "tests", "kept_test.go"), "package tests\n");
    await s.git(dir, "add", "-A");
    await s.git(dir, "commit", "-q", "-m", "сборка и правки");
    put(join(dir, "a_test.go"), "package main\n\nfunc TestOld() {}\nfunc TestNew() {}\n");
    put(join(dir, "old.test.ts"), '/*\nit("старый", check);\n*/\n');
    for (const path of OWN_TESTS) put(join(dir, path), "тест\n");

    const extra = outsideTests(await seen());
    expect(extra.length).toBeGreaterThan(50);
    await processSdk.experimental_execHostFile("/bin/sh", ["-ec", String(testerScope(since, extra).params["restore"])], { cwd: dir, env: s.env, encoding: "utf8", timeout: 10_000 });

    expect(outsideTests(await seen())).toEqual([]);
    for (const path of [...OWN_TESTS, "tests/kept_test.go"]) expect(s.exists(join(dir, path)), path).toBe(true);
    expect(s.read(join(dir, "a_test.go"))).toContain("TestNew");
    expect(s.read(join(dir, "old.test.ts"))).toBe('it("старый", check);\n');
  });

  it("перечень не обрезается: продуктовый файл за двумя сотнями тестовых данных виден", async () => {
    const { dir, seen } = await checked();
    for (let i = 0; i < 205; i += 1) put(join(dir, "e2e", "snap", `${i}.txt`), "снимок\n");
    put(join(dir, "zz_server.go"), "package main\n");
    const changes = await seen();
    expect(changes).toHaveLength(206);
    expect(changes.at(-1)).toEqual({ path: "zz_server.go", kind: "new" });
  });

  it("неизвестная вершина — отказ source_missing", async () => {
    await open();
    const dir = s.path("card-checker");
    await s.git(repo, "worktree", "add", "-q", "-b", "checker", dir, BRANCH);
    expect(await host().experimental_call("copyChanges", { repository: repo, request: "run-1", path: dir, since: "0".repeat(40) }))
      .toEqual({ ok: false, reason: "source_missing" });
  });
});
