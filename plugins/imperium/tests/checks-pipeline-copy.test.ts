import { vitestFailures } from "./support/check-digest.ts";
// К4 (T1575): у карточки заявки две рабочие копии — автора и его проверяющей работы. `check.run` берёт ту, чей HEAD равен
// вершине карточки и где отслеживаемое не тронуто; иначе итог неизвестен. git, host-вход и операция настоящие.
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { existsSync, mkdirSync, readdirSync, statSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import entry from "../host.ts";
import { rememberEnvironment } from "../src/core/orchestration/pipeline/thread-environment.ts";
import { readResult } from "../src/core/orchestration/pipeline/commands.ts";
import { readLastRun } from "../src/core/quality/check-store.ts";
import { acceptanceOperations, withHistory } from "./support/acceptance-kit.ts";
import { checkWorld } from "./support/check-host.ts";
import { OWNER } from "./support/ops-kit.ts";
import { createSandbox, type Sandbox } from "./support/p3c-repo-facts.ts";

let sandbox: Sandbox;
let w: ReturnType<typeof checkWorld>;
/** Что спрошено у host: метод и рабочая копия. */
let asked: { method: string; cwd: string }[];
let author: string;
let tester: string;
let authorHead: string;
let testerHead: string;
let unreadAfterCommand = false;
let harness: ReturnType<typeof experimental_createHostEntryHarness>;

const hosts = {
  experimental_client: () => ({
    call: (method: string, input: { cwd: string }) => {
      if (method === "workspaceState" && unreadAfterCommand && asked.some(call => call.method === "runCheckCommand")) {
        unreadAfterCommand = false;
        asked.push({ method, cwd: input.cwd });
        return Promise.resolve({ state: null });
      }
      asked.push({ method, cwd: input.cwd });
      return harness.experimental_call(method as never, input as never);
    },
  }),
} as never;

async function copy(repo: string, name: string, branch: string, from: string, file: string): Promise<string> {
  const path = sandbox.path(name);
  await sandbox.git(repo, "worktree", "add", "-q", "-b", branch, path, from);
  sandbox.write(join(path, file), `${file}\n`);
  return path;
}

beforeEach(async () => {
  sandbox = createSandbox();
  const repo = await sandbox.repo("web");
  sandbox.write(join(repo, "README.txt"), "проект\n");
  const base = await sandbox.commit(repo, "начало");
  author = await copy(repo, "author", "card", base, "code.txt");
  authorHead = await sandbox.commit(author, "работа автора");
  tester = await copy(repo, "tester", "card-test", authorHead, "tester.test");
  testerHead = await sandbox.commit(tester, "тесты тестировщика");
  const data = sandbox.path("data");
  mkdirSync(data);
  harness = experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: data, tempDir: sandbox.path() } });
  asked = [];
  unreadAfterCommand = false;
  w = checkWorld({ hosts });
  w.host.copies = { th1: author, thv: tester };
});
afterEach(() => {
  w.close();
  sandbox.close();
});

const criterion = (command: string) =>
  expect(w.send("criteria.modify", { change: "add", text: command, check: { command } })).toMatchObject({ status: "ok" });

const INSERT = "INSERT INTO pipeline_card (task_id, campaign_id, stage_key, kind, subject_task_id, step, round, head_commit, created_at, updated_at, created_by) " +
  "VALUES (?, 'c1', 'build', ?, ?, ?, 1, ?, 1, 1, 'seed')";
const cardOfT1 = (head: string | null) => w.run(INSERT, ["t1", "work", null, null, head]);

function qualityStage() {
  w.run("INSERT INTO pipeline (id,name,state,head_version,created_at,updated_at,created_by) VALUES ('development','Разработка','active',1,1,1,'seed')");
  w.run("INSERT INTO pipeline_version (pipeline_id,version,body_json,created_at,updated_at,created_by) VALUES ('development',1,?,1,1,'seed')", [JSON.stringify({
    stages: [{ key: "build", kind: "fanout", verify: [{ kind: "commands" }, {
      kind: "quality", mode: "no-regression", limits: { complexity: 10, functionLines: 80, fileLines: 600 }, byLanguage: {},
    }] }],
  })]);
  w.run("INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,created_at,updated_at,created_by) VALUES ('c1','development',1,'imperium/c1','running',1,1,'seed')");
}

/** Карточка `t1` с вершиной `head` и её проверяющая работа `tv` со своим тредом `thv`. */
function card(head: string | null): void {
  cardOfT1(head);
  w.k.seedTask("tv", { phase: "work" });
  w.k.seedAttempt("tv", "atv", "finished", { no: 1 });
  w.run("UPDATE execution_attempt SET host_id = 'h1', thread_id = 'thv' WHERE id = 'atv'");
  w.run(INSERT, ["tv", "verify", "t1", 0, null]);
}

const results = () => w.k.rows("SELECT result, reason FROM check_result ORDER BY rowid");
const recorded = () => w.k.rows("SELECT commit_sha FROM check_run ORDER BY run_no");
const commandCopies = () => asked.filter((one) => one.method === "runCheckCommand").map((one) => one.cwd);
/** Коммит из ответа команды, как он записан в журнал. */
const commitOf = () => {
  const [row] = w.k.rows("SELECT payload_json FROM event WHERE action = 'check.run' ORDER BY rowid DESC LIMIT 1") as { payload_json: string }[];
  return (JSON.parse(row!.payload_json) as { commit?: string | null }).commit;
};

describe("check.run карточки заявки выбирает рабочую копию по вершине", () => {
  it("повторившееся падение берёт базу первой попытки с копией и запоминает результат", async () => {
    const repo = await sandbox.repo("api");
    sandbox.write(join(repo, "api.check"), vitestFailures("loads the API client"));
    const base = await sandbox.commit(repo, "Клиент API и проверка");
    author = await copy(repo, "api-author", "api-client", base, "retry.txt");
    authorHead = await sandbox.commit(author, "Повтор запросов");
    w.host.copies = { th1: author };
    criterion("sh -c 'cat api.check; exit 1'");
    w.submit();
    cardOfT1(authorHead);
    qualityStage();
    w.run("UPDATE execution_attempt SET attempt_no = 2 WHERE task_id = 't1'");
    w.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,host_id,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by)
      SELECT 'lost-author',task_id,assignment_id,1,node_id,host_id,fence_epoch,fence_attempt,'failed_infra',1,1,'seed'
      FROM execution_attempt WHERE task_id = 't1'`);

    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(await w.verify()).toMatchObject({ status: "ok" });
    const runs = w.k.rows("SELECT run_id FROM check_run ORDER BY run_no") as { run_id: string }[];
    expect(results()).toEqual([{ result: "fail", reason: "command_failed" }, { result: "fail", reason: "command_failed" }]);
    expect(w.k.uow.read(reader => readResult(reader, runs[1]!.run_id))).toEqual({
      kind: "done", outcome: "fail", commit: authorHead,
      previousFailures: [{ criterionId: expect.any(String), command: "sh -c 'cat api.check; exit 1'", base, tool: "vitest", confirmed: true, old: ["api.test.ts > loads the API client"], fresh: [] }],
      preexisting: true,
    });
    expect(commandCopies()).toEqual([author, author, author, author]);
    expect(asked.filter(({ method }) => method === "runBaselineCommand")).toEqual([{ method: "runBaselineCommand", cwd: author }, { method: "runBaselineCommand", cwd: author }]);
    expect(readdirSync(sandbox.path()).filter(name => name.startsWith("imperium-retry-"))).toEqual([]);
    expect(await sandbox.git(author, "status", "--porcelain")).toBe("");
  });

  it.each([
    ["оба запуска дают разные тесты", "unavailable on this commit", ["loads the API client"], []],
    ["на исходном коммите только ошибка запуска", null, ["loads the API client"], []],
    ["есть и прежний, и новый тест", "loads the API client", ["loads the API client", "retries after 503"], ["retries after 503"]],
  ] as const)("%s", async (_case, before, current, fresh) => {
    const repo = await sandbox.repo("client");
    sandbox.write(join(repo, "README"), "Клиент API");
    if (before) sandbox.write(join(repo, "api.check"), vitestFailures(before));
    const base = await sandbox.commit(repo, "Исходная версия");
    const path = await copy(repo, "client-author", "client-tests", base, "retry.txt");
    sandbox.write(join(path, "api.check"), vitestFailures(...current));
    const head = await sandbox.commit(path, "Повтор запросов");
    w.host.copies = { th1: path };
    criterion("sh -c 'cat api.check; exit 1'");
    w.submit();
    cardOfT1(head);
    qualityStage();

    await w.verify();
    const [saved] = w.k.rows("SELECT run_id FROM check_run") as { run_id: string }[];
    const report = w.k.uow.read(reader => readResult(reader, saved!.run_id));
    if (fresh.length) expect(report).toMatchObject({
      kind: "done", outcome: "fail", preexisting: false,
      previousFailures: [{ old: ["api.test.ts > loads the API client"], fresh: ["api.test.ts > retries after 503"] }],
    });
    else expect(report).toEqual({ kind: "done", outcome: "fail", commit: head });
    const launches = asked.filter(({ method }) => method === "runBaselineCommand");
    if (before) expect(launches).toEqual([{ method: "runBaselineCommand", cwd: path }, { method: "runBaselineCommand", cwd: path }]);
    else expect(launches).toEqual([{ method: "runBaselineCommand", cwd: path }]);
    expect(readdirSync(sandbox.path()).filter(name => name.startsWith("imperium-retry-"))).toEqual([]);
  });

  it("потерянный ответ о состоянии копии требует повтора без возврата автору", async () => {
    criterion("true");
    w.submit();
    card(authorHead);
    qualityStage();
    unreadAfterCommand = true;
    expect(await w.verify()).toMatchObject({ status: "rejected", error: { code: "check_not_prepared", retryable: true } });
    expect(results()).toEqual([]);
  });

  it("изменение отслеживаемого файла командой не засчитывается после замера качества даже после восстановления", async () => {
    criterion("sh -c 'echo generated >> code.txt'");
    w.submit();
    card(authorHead);
    qualityStage();
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(results()).toEqual([{ result: "inconclusive", reason: "copy_changed" }]);
    expect(sandbox.read(join(author, "code.txt"))).toBe("code.txt\n");
  });

  it("после перезапуска повтор не скрывает изменение копии первым запуском команды", async () => {
    const result = await harness.experimental_call("retryCheckCommands", {
      cwd: author, head: authorHead, commands: ["sh -c 'if test -f flag; then rm flag; else touch flag; exit 1; fi'"],
      timeoutMs: 2000, guard: true,
    });
    expect(result).toEqual({ runs: null });
    expect(await sandbox.git(author, "status", "--porcelain")).toBe("");
  });

  it("вершина в копии тестировщика — команды идут там; коммит в ответе и записи; новые файлы копии не мешают", async () => {
    criterion("test -f tester.test");
    w.submit();
    card(testerHead);
    sandbox.write(join(tester, "build.log"), "сборка\n");
    const done = await w.verify();
    expect(done).toMatchObject({ status: "ok" });
    expect(results()).toEqual([{ result: "pass", reason: null }]);
    expect(commandCopies()).toEqual([tester]);
    expect(commitOf()).toBe(testerHead);
    expect(recorded()).toEqual([{ commit_sha: testerHead }]);
  });

  it("вершина в копии автора — команды идут там", async () => {
    criterion("test ! -f tester.test");
    w.submit();
    card(authorHead);
    const done = await w.verify();
    expect(results()).toEqual([{ result: "pass", reason: null }]);
    expect(commandCopies()).toEqual([author]);
    expect(commitOf()).toBe(authorHead);
  });

  it("копия автора на вершине изменена, проверяющая на той же вершине чиста — берётся чистая", async () => {
    criterion("test -f code.txt");
    w.submit();
    await sandbox.git(tester, "reset", "-q", "--hard", authorHead);
    card(authorHead);
    sandbox.write(join(author, "code.txt"), "правка после сдачи\n");
    await w.verify();
    expect(results()).toEqual([{ result: "pass", reason: null }]);
    expect(commandCopies()).toEqual([tester]);
  });

  it("изменённое отслеживаемое сохраняется и возвращается к вершине, новые файлы остаются", async () => {
    criterion("sh -c 'echo built >> tester.test; rm code.txt; echo out > build.log'");
    w.submit();
    card(testerHead);
    await w.verify();
    expect(results()).toEqual([{ result: "pass", reason: null }]);
    expect(await sandbox.git(tester, "status", "--porcelain")).toBe("?? build.log");
    await w.verify();
    expect(results()).toEqual([{ result: "pass", reason: null }, { result: "pass", reason: null }]);
    expect(commandCopies()).toEqual([tester, tester]);
  });

  it("у задачи вне заявки копия не откатывается: в ней может лежать незафиксированная работа", async () => {
    criterion("sh -c 'echo built >> code.txt'");
    w.submit();
    sandbox.write(join(author, "tester.test"), "не зафиксировано\n");
    await w.verify();
    expect(await sandbox.git(author, "status", "--porcelain")).toBe("M code.txt\n?? tester.test");
  });

  it("снимок сохраняет отслеживаемые правки, включая .vscode, и не меняет pass", async () => {
    sandbox.write(sandbox.path("web", ".git", "info", "exclude"), "check-*\nignored.txt\n");
    mkdirSync(join(tester, ".vscode"));
    sandbox.write(join(tester, ".vscode", "settings.json"), "начало\n");
    testerHead = await sandbox.commit(tester, "настройки редактора");
    criterion("sh -c 'touch check-start; while ! test -f check-end; do sleep 0.05; done'");
    w.submit();
    card(testerHead);
    const checked = w.verify();
    try {
      await vi.waitFor(() => expect(existsSync(join(tester, "check-start"))).toBe(true));
      sandbox.write(join(tester, "code.txt"), "правка во время проверки\n");
      sandbox.write(join(tester, "new.txt"), "новый файл\n");
      truncateSync(join(tester, "new.txt"), 1_048_577);
      sandbox.write(join(tester, ".vscode", "settings.json"), "изменено\n");
      sandbox.write(join(tester, "ignored.txt"), "игнорируется\n");
      mkdirSync(join(tester, ".zed"));
      sandbox.write(join(tester, ".zed", "settings.json"), "{}");
      mkdirSync(join(tester, ".venv"));
      sandbox.write(join(tester, ".venv", "pyvenv.cfg"), "локальное окружение\n");
    } finally {
      sandbox.write(join(tester, "check-end"), "");
      await checked;
    }

    const kept = await sandbox.git(tester, "for-each-ref", "--format=%(objectname)", "refs/imperium/kept");
    expect(kept).toMatch(/^[a-f0-9]{40}$/);
    expect(await sandbox.git(tester, "rev-parse", kept + "^")).toBe(testerHead);
    expect(await sandbox.git(tester, "diff-tree", "--no-commit-id", "--name-only", "-r", kept)).toBe(".vscode/settings.json\ncode.txt");
    expect(await sandbox.git(tester, "show", kept + ":code.txt")).toBe("правка во время проверки");
    expect(await sandbox.git(tester, "show", kept + ":.vscode/settings.json")).toBe("изменено");
    expect(sandbox.read(join(tester, ".vscode", "settings.json"))).toBe("начало\n");
    expect(statSync(join(tester, "new.txt")).size).toBe(1_048_577);
    expect(sandbox.read(join(tester, "code.txt"))).toBe("code.txt\n");
    expect(sandbox.read(join(tester, "ignored.txt"))).toBe("игнорируется\n");
    expect(existsSync(join(tester, ".zed", "settings.json"))).toBe(true);
    expect(existsSync(join(tester, ".venv", "pyvenv.cfg"))).toBe(true);
    expect(results()).toEqual([{ result: "pass", reason: null }]);
    const [event] = w.k.rows("SELECT payload_json FROM event WHERE action = 'check.run' ORDER BY rowid DESC LIMIT 1") as { payload_json: string }[];
    expect(JSON.parse(event!.payload_json)).toMatchObject({ kept_copy: { sha: kept, files: [".vscode/settings.json", "code.txt"] } });
    const [run] = w.k.rows("SELECT run_id FROM check_run") as { run_id: string }[];
    expect(w.k.uow.read((reader) => readResult(reader, run!.run_id)))
      .toEqual({ kind: "done", outcome: "pass", commit: testerHead });
    expect(w.k.uow.read((reader) => readLastRun(reader, "t1")))
      .toMatchObject({ complete: true, keptCopy: { sha: kept, files: [".vscode/settings.json", "code.txt"] } });
  });

  it("новый большой файл остаётся в копии без ссылки", async () => {
    criterion("touch ran");
    w.submit();
    card(testerHead);
    sandbox.write(join(tester, "huge.txt"), "");
    truncateSync(join(tester, "huge.txt"), 1_048_577);
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(results()).toEqual([{ result: "pass", reason: null }]);
    expect(await sandbox.git(tester, "for-each-ref", "refs/imperium/kept")).toBe("");
    expect(statSync(join(tester, "huge.txt")).size).toBe(1_048_577);
    expect(existsSync(join(tester, "ran"))).toBe(true);
  });

  it("сбой сохранения — временный отказ, данные и прежняя вершина целы", async () => {
    criterion("sh -c 'echo changed > code.txt'");
    w.submit();
    card(testerHead);
    mkdirSync(sandbox.path("web", ".git", "refs", "imperium"));
    sandbox.write(sandbox.path("web", ".git", "refs", "imperium", "kept"), testerHead + "\n");
    expect(await w.verify()).toMatchObject({ status: "rejected", error: { code: "check_not_prepared", retryable: true } });
    expect(results()).toEqual([]);
    expect(sandbox.read(join(tester, "code.txt"))).toBe("changed\n");
    expect(await sandbox.git(tester, "rev-parse", "HEAD")).toBe(testerHead);
  });

  it("checkout внутри команды — временный отказ, pass не записывается", async () => {
    criterion("GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null git -c core.hooksPath=/dev/null checkout --detach -q HEAD^");
    w.submit();
    card(testerHead);
    expect(await w.verify()).toMatchObject({ status: "rejected", error: { code: "check_not_prepared", retryable: true } });
    expect(results()).toEqual([]);
    expect(await sandbox.git(tester, "rev-parse", "HEAD")).toBe(authorHead);
  });

  it("треда автора больше нет — копия берётся по окружению, которое запомнил надзор", async () => {
    criterion("test ! -f tester.test");
    w.submit();
    card(authorHead);
    w.k.uow.run((tx) => rememberEnvironment(tx, "th1", "copy:th1", 1));
    w.host.gone = ["th1"];
    await w.verify();
    expect(results()).toEqual([{ result: "pass", reason: null }]);
    expect(commandCopies()).toEqual([author]);
  });

  it("в копии на вершине изменено отслеживаемое — inconclusive, команды не запускаются", async () => {
    criterion("touch ran");
    w.submit();
    card(testerHead);
    sandbox.write(join(tester, "code.txt"), "правка после фиксации\n");
    const done = await w.verify();
    expect(done).toMatchObject({ status: "ok" });
    expect(results()).toEqual([{ result: "inconclusive", reason: "copy_changed" }]);
    expect(commandCopies()).toEqual([]);
    expect([existsSync(join(tester, "ran")), existsSync(join(author, "ran"))]).toEqual([false, false]);
    expect(commitOf()).toBeNull();
    expect(recorded()).toEqual([{ commit_sha: null }]);
  });

  it.each([["чужая вершина", "f".repeat(40)], ["вершина не записана", null]])("%s — копии нет: inconclusive и для файловых критериев", async (_name, head) => {
    criterion("touch ran");
    expect(w.add()).toMatchObject({ status: "ok" });
    w.submit();
    card(head);
    await w.verify();
    expect(results()).toEqual([{ result: "inconclusive", reason: "copy_missing" }, { result: "inconclusive", reason: "copy_missing" }]);
    expect(commandCopies()).toEqual([]);
    expect(w.reads("files.read")).toEqual([]);
  });

  it("перед приёмкой карточки читается та же копия, где шла проверка, и команды не запускаются", async () => {
    w.close();
    // Приёмку карточки ведёт только шаг конвейера; здесь важно чтение хоста, поэтому цель приёмки допускает всегда.
    const world = withHistory(checkWorld({ hosts, register: acceptanceOperations, acceptGoal: () => undefined }));
    w = world;
    w.host.copies = { th1: author, thv: tester };
    criterion("test -f tester.test");
    expect(world.submitted()).toMatchObject({ status: "ok" });
    card(testerHead);
    await w.verify();
    asked.length = 0;
    const body = w.envelope("task.accept", {}, { scope: { task: "t1", project: "p1", campaign: "c1" } });
    await w.prepare.execute(body, w.k.evidence(OWNER, body));
    expect(asked).toEqual([{ method: "workspaceHead", cwd: author }, { method: "workspaceHead", cwd: tester }, { method: "workspaceState", cwd: tester }]);
  });
});
