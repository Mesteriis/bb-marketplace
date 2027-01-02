// P3C-09b: host-вход плагина. Вход один, методы перечислены — чтение фактов Git, ветка заявки (К3) и проверка командами
// (К4) и граф кода. В процесс на машине владельца попадают только файлы закрытого перечня.
import * as processSdk from "@get-bb/plugin-sdk/process";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { closeSync, constants, openSync, readdirSync, readFileSync, writeSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import entry from "../host.ts";
import { createGitLaunch, createRepoFactsHandlers, HostRepoRefusalSchema } from "../src/adapters/bb/projects-repo-facts-host.ts";
import { REPO_REFUSALS, storedAddress } from "../src/core/application/projects/repo-facts.ts";
import { createSandbox, type Sandbox } from "./support/p3c-repo-facts.ts";

const ROOT = new URL("../", import.meta.url).pathname;
const METHODS = ["collectRepoFacts", "openRequestBranch", "mergeIntoRequestBranch", "reserveRequestMerge", "mergeRequestResult", "requestResultMerged", "readProofCommit", "readProjectChoice", "prepareProductRepository", "putRequestFile", "checkRequestResult", "commitCardWork", "cardScope", "copyChanges", "readCopyChangedPaths", "schemeGraphBasis", "inspectCardCopy", "tidyRequestRef", "tidyAttemptHead", "requestBranchAuthor", "requestBranchHead", "specialistEvidence", "requestBranchAhead", "installChecker", "runCheckCommand", "retryCheckCommands", "cardCheckBase", "runBaselineCommand", "workspaceState", "workspaceHead", "restoreWorkspace", "qualityPerformanceCleanup", "qualityPerformancePlan", "qualityPerformance", "qualitySource", "qualityVet", "qualitySnapshot", "qualityRead", "qualityReadBatch", "qualityPaths", "verifyResultFiles", "readProjectInventory", "readProjectMapChanges"];
const HOST_TEXT = readFileSync(join(ROOT, "host.ts"), "utf8");

/** Все указатели модулей файла: статические и динамические, реэкспорты и импорты только типов. */
function specifiers(file: string): string[] {
  const { importedFiles } = ts.preProcessFile(readFileSync(file, "utf8"), true, true);
  return importedFiles.map(({ fileName }) => fileName);
}

/** Граф импорта от `host.ts`: файлы проекта и всё внешнее. */
function graph(): { files: string[]; external: string[] } {
  const files = new Set([join(ROOT, "host.ts")]);
  const external = new Set<string>();
  for (const file of files) {
    for (const name of specifiers(file)) {
      if (name.startsWith(".")) files.add(join(dirname(file), name));
      else external.add(name);
    }
  }
  return { files: [...files].map((file) => relative(ROOT, file)).sort(), external: [...external].sort() };
}

describe("(1), (2): вход один, методы перечислены, своей логики нет", () => {
  it("контракт и обработчики — ровно перечисленные; сигналов и dispose нет", () => {
    expect(Object.keys(entry.contract)).toEqual([...METHODS, "codeGraphInstall", "codeGraphBuild", "codeGraphQuery", "codeGraphForget", "codeGraphState", "liveStart", "liveWait", "liveAct", "liveBeat", "liveStop", "warmClaudeProbe", "prepareRoleToolset", "roleToolsetCopyClean"]);
    expect(Object.keys(entry.handlers)).toEqual([...METHODS, "codeGraphInstall", "codeGraphBuild", "codeGraphState", "codeGraphForget", "codeGraphQuery", "liveStart", "liveWait", "liveBeat", "liveAct", "liveStop", "prepareRoleToolset", "roleToolsetCopyClean", "warmClaudeProbe"]);
    expect(entry.experimental_signals).toBeUndefined();
    expect(entry.dispose).toBeUndefined();
  });

  it("двенадцать импортов, один оператор export default, ничего чужого", () => {
    expect(specifiers(join(ROOT, "host.ts"))).toEqual([
      "@get-bb/plugin-sdk/host", "./src/adapters/bb/check-commands-host.ts", "./src/adapters/bb/projects-repo-facts-host.ts",
      "./src/adapters/bb/quality-host.ts", "./src/adapters/bb/request-branch-host.ts", "./src/adapters/bb/project-map-git.ts",
      "./src/adapters/bb/code-graph/index.ts", "./src/adapters/bb/project-inventory.ts",
      "./src/adapters/bb/live-contract.ts", "./src/adapters/bb/live-host.ts",
      "./src/adapters/bb/role-toolset-contract.ts", "./src/adapters/bb/role-toolset-host.ts",
    ]);
    const source = ts.createSourceFile("host.ts", HOST_TEXT, ts.ScriptTarget.ES2022, true);
    const rest = source.statements.filter((node) => !ts.isImportDeclaration(node));
    expect(rest.map((node) => ts.isExportAssignment(node) && node.isExportEquals !== true)).toEqual([true]);
    // Выражение — литерал: фабрика без аргументов, то есть пределы и запуск git — карточки P3C-09.
    expect((rest[0] as ts.ExportAssignment).expression.getText(source).replace(/\s+/g, " ")).toBe(
      "experimental_defineHostEntry({ contract: { ...repoFactsContract, ...requestBranchContract, ...checkCommandsContract, ...qualityHostContract, ...inventoryContract, ...projectMapGitContract, ...codeGraphContract, ...liveHostContract, ...roleToolsetContract }, handlers: { ...createRepoFactsHandlers(), ...createRequestBranchHandlers(), ...createCheckCommandHandlers(), ...createQualityHostHandlers(), ...inventoryHandlers, ...projectMapGitHandlers, ...codeGraphHandlers(), ...createLiveHostHandlers(), ...roleToolsetHandlers }, })",
    );
    expect(HOST_TEXT).not.toMatch(/environment-probe|mcp|bridge/i);
  });
});

describe("(8): вход объявлен в пакете", () => {
  it("bb.host, перечень файлов пакета и проверка типов называют host.ts", () => {
    const json = (file: string) => JSON.parse(readFileSync(join(ROOT, file), "utf8"));
    expect(json("package.json").bb.host).toBe("./host.ts");
    expect(json("package.json").files).toContain("host.ts");
    expect(json("tsconfig.json").include).toContain("host.ts");
  });
});

describe("(3): граф импорта host-входа — закрытый перечень", () => {
  it("перечисленные файлы проекта, парсер TS, zod, модули SDK и встроенные модули Node", () => {
    const { files, external } = graph();
    expect(files).toEqual([
      "assets/imperium-check.mjs", "host.ts", "src/adapters/bb/card-diff.ts", "src/adapters/bb/card-excludes.ts", "src/adapters/bb/card-service-files.ts",
      "src/adapters/bb/check-command-steady.ts", "src/adapters/bb/check-commands-host.ts", "src/adapters/bb/check-previous-run.ts", "src/adapters/bb/check-processes.ts",
      "src/adapters/bb/check-runner-host.ts", "src/adapters/bb/check-workspace-restore.ts", "src/adapters/bb/code-graph/ast-bro.ts",
      "src/adapters/bb/code-graph/file-lock.ts", "src/adapters/bb/code-graph/graphicle.ts", "src/adapters/bb/code-graph/index.ts",
      "src/adapters/bb/code-graph/install.ts", "src/adapters/bb/code-graph/sandbox.ts", "src/adapters/bb/code-graph/scratch.ts",
      "src/adapters/bb/code-graph/snapshot.ts", "src/adapters/bb/empty-repository.ts", "src/adapters/bb/host-program.ts", "src/adapters/bb/live-contract.ts", "src/adapters/bb/live-host.ts", "src/adapters/bb/product-repository.ts",
      "src/adapters/bb/project-code-ref.ts", "src/adapters/bb/project-inventory.ts", "src/adapters/bb/project-map-git.ts",
      "src/adapters/bb/projects-repo-facts-host.ts", "src/adapters/bb/quality-host.ts", "src/adapters/bb/quality-layer-git.ts",
      "src/adapters/bb/quality-layer-paths.ts", "src/adapters/bb/quality-performance-copy.ts", "src/adapters/bb/quality-performance-host.ts",
      "src/adapters/bb/quality-performance-policy.ts", "src/adapters/bb/quality-performance-recovery.ts", "src/adapters/bb/quality-performance-tree.ts",
      "src/adapters/bb/quality-policy-file.ts", "src/adapters/bb/quality-process-time.ts", "src/adapters/bb/quality-process.ts",
      "src/adapters/bb/quality-program.ts", "src/adapters/bb/quality-source-programs.ts", "src/adapters/bb/quality-source.ts", "src/adapters/bb/quality-vet.ts",
      "src/adapters/bb/repo-config-policy.ts", "src/adapters/bb/request-branch-card.ts", "src/adapters/bb/request-branch-disk.ts",
      "src/adapters/bb/request-branch-git.ts", "src/adapters/bb/request-branch-host.ts", "src/adapters/bb/request-branch-owner.ts",
      "src/adapters/bb/request-branch-tidy.ts", "src/adapters/bb/request-result-check-host.ts", "src/adapters/bb/result-merge-window.ts",
      "src/adapters/bb/role-toolset-contract.ts", "src/adapters/bb/role-toolset-files.ts", "src/adapters/bb/role-toolset-host.ts", "src/adapters/bb/role-toolset-settings.ts",
      "src/adapters/bb/strict-json.ts", "src/adapters/bb/tester-disable-js.ts", "src/adapters/bb/tester-disable.ts",
      "src/core/application/projects/repo-refusals.ts", "src/core/context/sensitive/scan.ts", "src/core/context/sensitive/value-ref.ts",
      "src/core/domain/card-scope-assessment.ts", "src/core/domain/card-scope.ts", "src/core/domain/check-digest.ts", "src/core/domain/check-outcome.ts",
      "src/core/domain/code-graph.ts", "src/core/domain/introduction.ts", "src/core/domain/pipeline-check-words.ts", "src/core/domain/pipeline-checks.ts", "src/core/domain/pipeline-commands.ts", "src/core/domain/project-passport.ts",
      "src/core/domain/quality-i18n.ts", "src/core/domain/quality-layers.ts", "src/core/domain/quality-performance.ts", "src/core/domain/role-resources.ts", "src/core/domain/role-toolset-defaults.ts", "src/core/domain/role-toolset.ts", "src/core/domain/service-paths.ts",
      "src/core/domain/test-files.ts", "src/core/federation/protocol/canonical-json.ts", "src/core/ports/code-graph.ts", "src/core/ports/errors.ts",
      "src/core/ports/file-check.ts", "src/core/ports/live.ts", "src/core/ports/quality-measure.ts", "src/core/ports/repo-refusal.ts", "src/core/quality/code-files.ts",
      "src/core/storage/sensitive-names.ts",
    ]);
    const builtin = (name: string) => name.startsWith("node:") && builtinModules.includes(name.slice("node:".length));
    expect(external.filter((name) => !builtin(name))).toEqual(["@get-bb/plugin-sdk", "@get-bb/plugin-sdk/host", "@get-bb/plugin-sdk/process", "typescript", "zod"]);
  });
});

describe("(4)–(7): стенд host-entry SDK", () => {
  let s: Sandbox;
  beforeEach(() => void (s = createSandbox()));
  afterEach(() => {
    vi.unstubAllEnvs();
    s.close();
  });

  const harness = () => experimental_createHostEntryHarness(entry);
  const temporary = () => readdirSync(tmpdir()).filter((name) => name.startsWith("imperium-git-"));
  /** Временные файлы входа — в своём каталоге теста: чужие прогоны в общем каталоге в счёт не идут. */
  const ownTmp = () => {
    s.write(s.path(".keep"), "");
    vi.stubEnv("TMPDIR", s.path());
  };

  it("репозиторий с одним корнем — ok, корень тот же, что у git", async () => {
    const dir = await s.repo("repo");
    await s.commit(dir, "первый");
    await s.commit(dir, "второй");
    const root = await s.git(dir, "rev-list", "--max-parents=0", "HEAD");
    expect(await harness().experimental_call("collectRepoFacts", { path: dir })).toMatchObject({ ok: true, roots: [root], incomplete: false });
  });

  it("каталог без .git — отказ причиной из перечня", async () => {
    const answer = await harness().experimental_call("collectRepoFacts", { path: s.path() });
    expect(answer).toEqual({ ok: false, reason: "repo_layout_not_allowed" });
    expect(REPO_REFUSALS).toContain("repo_layout_not_allowed");
  });

  it("probeEnvironment не объявлен — отказ стенда, обработчик чтения не вызван", async () => {
    const spy = vi.spyOn(entry.handlers, "collectRepoFacts");
    const call = harness().experimental_call as unknown as (method: string, input: unknown) => Promise<unknown>;
    await expect(call("probeEnvironment", {})).rejects.toThrow("probeEnvironment");
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("лишнее поле входа — отказ контракта, обработчик не вызван", async () => {
    const spy = vi.spyOn(entry.handlers, "collectRepoFacts");
    const call = harness().experimental_call as unknown as (method: string, input: unknown) => Promise<unknown>;
    await expect(call("collectRepoFacts", { path: s.path(), extra: 1 })).rejects.toThrow("extra");
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("остановка после вызова: удержаний, сигналов и временных каталогов 0", async () => {
    const dir = await s.repo("repo");
    await s.commit(dir, "первый");
    ownTmp();
    const host = harness();
    await host.experimental_call("collectRepoFacts", { path: dir });
    await host.experimental_dispose();
    expect(host.experimental_getRetainedWorkerLeaseCount()).toBe(0);
    expect(host.experimental_getSignals()).toEqual([]);
    expect(temporary()).toEqual([]);
  });

  /** Писатель FIFO открывается только при живом читателе; пока он открыт и молчит, читатель ждёт в `read`. */
  async function reader(fifo: string): Promise<number> {
    return vi.waitFor(() => openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK), { timeout: 3_000 });
  }

  it.each([["отмена вызова", "cancel"], ["остановка процесса входа", "dispose"]])(
    "(выход 7) %s во время команды git: процесс снят, временных каталогов нет", async (_name, how) => {
      const dir = await s.repo("repo");
      // Репозиторий без коммитов: `HEAD` ищется в `packed-refs`, а там FIFO — git стоит, пока его не снимут.
      const fifo = join(dir, ".git", "packed-refs");
      await processSdk.experimental_execHostFile("mkfifo", [fifo], { cwd: s.path(), env: {}, encoding: "utf8" });
      ownTmp();
      const host = harness();
      const controller = new AbortController();
      const call = host.experimental_call("collectRepoFacts", { path: dir }, { signal: controller.signal }).catch(() => undefined);
      const writer = await reader(fifo);
      try {
        if (how === "cancel") controller.abort();
        else await host.experimental_dispose();
        await call;
        // `EPIPE` — читателей не осталось: процесс git снят, а не доживает до предела команды.
        await vi.waitFor(() => expect(() => writeSync(writer, "x")).toThrow("EPIPE"), { timeout: 3_000 });
        await vi.waitFor(() => expect(temporary()).toEqual([]));
      } finally {
        closeSync(writer);
      }
    });

  it("(выход 7) отмена снимает SIGKILL и программу, не принимающую SIGTERM; временный каталог удалён", async () => {
    const dir = await s.repo("repo");
    ownTmp();
    const real = createGitLaunch();
    // Метка появляется после подписки на SIGTERM: отменять раньше — значит проверять не то.
    const script = `process.on("SIGTERM", () => {}); require("node:fs").writeFileSync(${JSON.stringify(s.path("ready"))}, String(process.pid)); setTimeout(() => {}, 8000)`;
    const stubborn = createRepoFactsHandlers({ launch: (_args, options) => real(["-e", script], { ...options, command: process.execPath }) });
    const controller = new AbortController();
    const started = Date.now();
    const answer = stubborn.collectRepoFacts({ path: dir }, { signal: controller.signal });
    await vi.waitFor(() => expect(s.exists(s.path("ready"))).toBe(true), { timeout: 3_000 });
    expect(temporary()).toHaveLength(1);
    controller.abort();
    expect(await answer).toEqual({ ok: false, reason: "host_no_answer" });
    // Ответ отдан после гибели процесса: сигнал 0 некому доставить.
    expect(() => process.kill(Number(s.read(s.path("ready"))), 0)).toThrow("ESRCH");
    expect(temporary()).toEqual([]);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("(выход 7): отмена, пришедшая до запуска", () => {
  it("программа снимается сразу, отказ — host_no_answer", async () => {
    const controller = new AbortController();
    controller.abort();
    const started = Date.now();
    await expect(createGitLaunch()(["-e", "setTimeout(() => {}, 8000)"], {
      command: process.execPath, cwd: tmpdir(), env: {}, timeoutMs: 10_000, signal: controller.signal,
    })).rejects.toThrow("host_no_answer");
    expect(Date.now() - started).toBeLessThan(4_000);
  });
});

describe("(9): перенос в лист значения не меняет", () => {
  it("причины отказа, замаскированные имена настроек и адрес без учётных данных", () => {
    expect(REPO_REFUSALS).toEqual([
      "project_unreadable", "source_missing", "source_ambiguous", "source_foreign_host", "source_path_invalid", "source_changed",
      "repo_layout_not_allowed", "repo_config_not_allowed", "git_failed", "git_timeout", "git_output_too_large", "host_no_answer",
      "repo_changed_during_read", "commit_id_malformed", "repo_config_changed", "repo_config_rollback_failed",
    ]);
    const settings = [
      "include.path", "includeIf.*.path", "alias.*", "filter.*.clean", "filter.*.smudge", "filter.*.process",
      "merge.*.driver", "branch.*.mergeOptions", "core.sparseCheckout", "extensions.partialClone", "remote.*.promisor",
      "extensions.relativeWorktrees", "extensions.refStorage", "url.*.insteadOf", "remote.origin.url",
      "future.option", "hook.*.command",
    ];
    const valid = (setting: string) => HostRepoRefusalSchema.safeParse({ ok: false, reason: "repo_config_not_allowed", setting }).success;
    expect(settings.every(valid)).toBe(true);
    expect(valid("url.https://name:password@example.invalid.insteadof")).toBe(false);
    expect(storedAddress("https://user:pw@Example.com/a.git?x=1")).toBe("https://Example.com/a.git");
  });
});
