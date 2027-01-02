// К4 (T1575): вид проверки `command` — команда плана в критерии, запуск на host, код выхода и конец вывода в записи запуска.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shownMark } from "../src/core/application/shown-mark.ts";
import { actionSubjects } from "../src/core/application/permissions/vocab.ts";
import { failedCommands } from "../src/core/orchestration/pipeline/commands.ts";
import { createSanitizer } from "../src/core/context/sanitizer.ts";
import type { CheckObservation, CommandRun } from "../src/core/ports/file-check.ts";
import { readCriteriaState, readLastRun, taskEvidenceView } from "../src/core/quality/check-store.ts";
import { evidenceCompleteProjection } from "../src/core/quality/index.ts";
import { acceptanceOperations, SCOPE, withHistory } from "./support/acceptance-kit.ts";
import { renderCheckFixture } from "./support/check-digest.ts";
import { checkWorld } from "./support/check-host.ts";
import { OWNER } from "./support/ops-kit.ts";

let w: ReturnType<typeof checkWorld>;
beforeEach(() => {
  w = checkWorld();
});
afterEach(() => w.close());

const COMMAND = "go test ./...";
const command = (text = COMMAND, over = {}) =>
  w.send("criteria.modify", { change: "add", text: "Тесты проходят", check: { command: text } }, over);
/** Критерий-команда и сданная задача. */
function ready(text = COMMAND): void {
  expect(command(text)).toMatchObject({ status: "ok" });
  w.submit();
}
const results = () => w.k.rows("SELECT result, reason, evidence_id IS NOT NULL AS proven FROM check_result ORDER BY rowid");
const outputs = () => w.k.rows("SELECT command, exit_code, timed_out, tail, duration_ms FROM check_command_output ORDER BY rowid");
const read = <T>(fn: Parameters<typeof w.k.uow.read<T>>[0]) => w.k.uow.read(fn);
const proven = () => read((rd) => evidenceCompleteProjection(taskEvidenceView(rd, "t1")!).evidence_complete);

describe("критерий-команда", () => {
  it("записывается без пути и читается видом command; правка без check его наследует", () => {
    expect(command()).toMatchObject({ status: "ok" });
    expect(w.criteria()).toMatchObject([{ version: 1, expect: { kind: "command", path: "", value: COMMAND } }]);
    const [{ id }] = w.criteria();
    expect(w.send("criteria.modify", { change: "edit", criterion_id: id, text: "Тесты и линт проходят" })).toMatchObject({ status: "ok" });
    expect(w.criteria()).toMatchObject([{ version: 2, expect: { kind: "command", value: COMMAND } }]);
  });

  it.each([["пустая", " "], ["две строки", "a\nb"], ["NUL", "a\u0000b"], ["длиннее предела", "x".repeat(2001)]])("команда %s — invalid_payload", (_name, text) => {
    expect(command(text)).toMatchObject({ status: "rejected", error: { code: "invalid_payload" } });
  });

  it("после первой попытки критерий закрыт: исполнитель команду не меняет", () => {
    ready();
    expect(command("true")).toMatchObject({ status: "rejected", error: { code: "criteria_locked" } });
  });
});

describe("check.run с командами", () => {
  it("код 0 — pass и доказательство; в записи команда, код выхода и конец вывода; исполняется только команда критерия", async () => {
    ready();
    w.host.commands[COMMAND] = { exitCode: 0, tail: "ok  example 0.3s", durationMs: 1234 };
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(w.reads("runCheckCommand")).toStrictEqual([{ hostId: "h1", cwd: "/w/t1", command: COMMAND, timeoutMs: 600_000 }]);
    expect(results()).toEqual([{ result: "pass", reason: null, proven: 1 }]);
    expect(outputs()).toEqual([{ command: COMMAND, exit_code: 0, timed_out: 0, tail: "ok  example 0.3s", duration_ms: 1234 }]);
    expect(w.k.rows("SELECT command, result, covers_paths_json FROM evidence")).toEqual([{ command: COMMAND, result: "pass", covers_paths_json: '["*"]' }]);
    expect(proven()).toBe(true);
    expect(read((rd) => readLastRun(rd, "t1"))).toEqual({
      runNo: 1, complete: true,
      items: [{ criterionId: w.criteria()[0]!.id, command: COMMAND, result: "pass", reason: null, exitCode: 0, timedOut: false, tail: "ok  example 0.3s", durationMs: 1234 }],
    });
    expect(read((rd) => readCriteriaState(rd, "t1"))).toMatchObject({ complete: true, criteria: [{ passed: true }] });
  });

  it("код 1 — fail с хвостом вывода; повторный запуск после правки тестировщика — новый номер и pass", async () => {
    ready();
    w.host.commands[COMMAND] = { exitCode: 1, tail: "--- FAIL: TestDone" };
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(results()).toEqual([{ result: "fail", reason: "command_failed", proven: 1 }]);
    expect(outputs()).toMatchObject([{ exit_code: 1, tail: "--- FAIL: TestDone" }]);
    expect(proven()).toBe(false);
    w.host.commands[COMMAND] = { exitCode: 0, tail: "ok" };
    w.host.state = `git:${"b".repeat(40)}:${"0".repeat(64)}`;
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(read((rd) => readLastRun(rd, "t1"))).toMatchObject({ runNo: 2, items: [{ result: "pass", exitCode: 0 }] });
    expect(proven()).toBe(true);
  });

  it("срок вышел — fail command_timeout", async () => {
    ready();
    w.host.commands[COMMAND] = { exitCode: null, timedOut: true, tail: "зависло" };
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(results()).toEqual([{ result: "fail", reason: "command_timeout", proven: 1 }]);
    expect(outputs()).toMatchObject([{ exit_code: null, timed_out: 1 }]);
  });

  it("программа не запустилась либо host не ответил — не pass и не fail, запуск неполный", async () => {
    ready();
    w.host.commands[COMMAND] = { exitCode: null, tail: "рабочей копии нет" };
    expect(await w.verify()).toMatchObject({ status: "ok" });
    w.host.commands[COMMAND] = "host offline";
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(results()).toEqual([{ result: "inconclusive", reason: "command_not_run", proven: 0 }, { result: "inconclusive", reason: "command_not_run", proven: 0 }]);
    expect(read((rd) => readLastRun(rd, "t1"))!.complete).toBe(false);
  });

  it("127 при программе на месте (сборка без пакетов) — fail с хвостом: чинит автор", async () => {
    ready();
    w.host.commands[COMMAND] = { exitCode: 127, tail: "sh: vite: command not found" };
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(results()).toEqual([{ result: "fail", reason: "command_failed", proven: 1 }]);
    expect(outputs()).toMatchObject([{ exit_code: 127, tail: "sh: vite: command not found" }]);
  });

  it("нет самой программы команды — своя причина и не fail: возврат автору за настройку машины не тратится", async () => {
    ready();
    w.host.commands[COMMAND] = { exitCode: 127, tail: "sh: go: command not found", missing: true };
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(results()).toEqual([{ result: "inconclusive", reason: "command_missing", proven: 0 }]);
    expect(outputs()).toMatchObject([{ exit_code: 127 }]);
    expect(read((rd) => readLastRun(rd, "t1"))!.complete).toBe(false);
  });

  it("итог другой команды, чем у критерия, ничего не доказывает", async () => {
    const { judge } = await import("../src/core/quality/file-check.ts");
    ready();
    const [{ id, version }] = w.criteria();
    const other = { criterionId: id, version, path: "", read: null, run: { command: "true", exitCode: 0, timedOut: false, tail: "", durationMs: 1 } };
    const observation = w.observe("c1", {}, { workspace: "git:a:1", criteria: [other] });
    expect(judge(observation, other, { kind: "command", value: COMMAND })).toMatchObject({ result: "inconclusive", reason: "command_not_run" });
  });

  it("хвост перед записью: секреты по именам полей скрыты, управляющие знаки убраны, не длиннее 4000", async () => {
    w.close();
    w = checkWorld({ sanitizer: createSanitizer(() => []) });
    ready();
    const value = ["abc", "123456789xyz"].join("");
    const tail = `${"x\n".repeat(5000)}DEPLOY_TOKEN=${value}\npassword: ${value}\n\u001b[32mPASS\u001b[0m a\u0000b\n`;
    w.host.commands[COMMAND] = { exitCode: 0, tail };
    expect(await w.verify()).toMatchObject({ status: "ok" });
    const [{ tail: stored }] = outputs() as [{ tail: string }];
    expect(stored).not.toContain(value);
    expect(stored.endsWith("DEPLOY_TOKEN=[redacted]\npassword: [redacted]\nPASS ab\n")).toBe(true);
    expect(stored.length).toBeLessThanOrEqual(4000);
  });

  it("итог и хвост очищены до записи, включая секрет на границе", async () => {
    w.close();
    const secret = "sample-only-secret-for-checks";
    w = checkWorld({ sanitizer: createSanitizer(() => [{ ref: "", value: secret }, { ref: "", value: "X7aQ" }]) });
    ready();
    const digest = {
      tool: "vitest", unit: "tests" as const, passed: 8331, failed: 4, skipped: 0, warnings: null, hidden: 0, lines: 15,
      failures: [
        { name: `имя ${secret}`, text: `ожидалось 2: ${secret}` },
        { name: "граница", text: "Первая строка\nЗапись осталась целой\n" + "x".repeat(3949) + "sample-only-sec" },
        { name: "z".repeat(285) + "sample-only-sec", text: "Безопасная ошибка" },
        { name: "Ещё в выводе:", text: "secret-for-checks" + "x".repeat(966) + "\nБезопасный хвост" },
      ],
      more: ["a".repeat(285) + "sample-only-sec"],
    };
    w.host.commands[COMMAND] = { exitCode: 0, tail: `Черновик ${secret}\nМетка доX7aQпосле\nГотово`, digest };
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(results()).toEqual([{ result: "pass", reason: null, proven: 1 }]);
    const item = read((rd) => readLastRun(rd, "t1"))!.items[0];
    expect(item).toMatchObject({ exitCode: 0, tail: "Черновик [redacted]\nМетка до[redacted]после\nГотово", digest: {
      passed: 8331, failed: 4, failures: [
        { name: "имя [redacted]", text: "ожидалось 2: [redacted]" },
        { name: "граница", text: expect.stringContaining("Запись осталась целой") },
        { name: "[Обрезанное имя скрыто]", text: "Безопасная ошибка" },
        { name: "Ещё в выводе:", text: expect.stringContaining("Безопасный хвост") },
      ], more: ["[Обрезанное имя скрыто]"],
    } });
    const [stored] = w.k.rows("SELECT digest_json, tail FROM check_command_output");
    expect(JSON.stringify(stored)).not.toContain("sample-only-sec");
    expect(JSON.stringify(stored)).not.toContain("secret-for-checks");
    expect(JSON.stringify(item)).not.toContain("sample-only-sec");
    w.host.commands[COMMAND] = { exitCode: 1, tail: "Конец вывода", digest };
    w.host.state = `git:${"b".repeat(40)}:${"0".repeat(64)}`;
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(w.k.uow.run((tx) => tx.run(`INSERT INTO pipeline_check
      (task_id,step,round,run_id,commit_sha,started_at,finished_at,outcome,created_at,updated_at,created_by)
      SELECT 't1',0,1,run_id,'head',1,2,'fail',1,1,'seed' FROM check_run WHERE task_id='t1' AND run_no=2`))).toMatchObject({ ok: true });
    const note = read((rd) => failedCommands(rd, "t1", 0, 1, renderCheckFixture));
    expect(note).toContain("имя [redacted]\nожидалось 2: [redacted]");
    expect(note).not.toContain("sample-only-sec");
    expect(note).not.toContain("secret-for-checks");
  });

  it("записывает оба целых края дополнительного вывода, скрывая обрывки строк", async () => {
    w.close();
    w = checkWorld({ sanitizer: createSanitizer(() => [{ ref: "", value: "begin-secret-end" }]) });
    ready();
    const text = "Причина\n" + "x".repeat(980) + "begin-secret"
      + "\n[Часть вывода пропущена]\n"
      + "secret-end" + "x".repeat(982) + "\nКонец";
    w.host.commands[COMMAND] = { exitCode: 1, tail: "", digest: {
      tool: "vitest", unit: "tests", passed: 0, failed: 1, skipped: 0, warnings: null, hidden: 0, lines: 20,
      failures: [{ name: "Ещё в выводе:", text }], more: [],
    } };
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(read(rd => readLastRun(rd, "t1"))!.items[0].digest?.failures).toEqual([
      { name: "Ещё в выводе:", text: "Причина\n[Часть вывода пропущена]\nКонец" },
    ]);
  });

  it("повтор той же команды, пока первая идёт, присоединяется к ней: команда проекта запускается один раз", async () => {
    ready();
    let release!: () => void;
    w.host.gate = new Promise<void>((resolve) => (release = resolve));
    const body = w.envelope("check.run", {}, {});
    const first = w.prepare.execute(body, w.k.evidence(OWNER, body));
    const second = w.prepare.execute(body, w.k.evidence(OWNER, body));
    await vi.waitFor(() => expect(w.reads("runCheckCommand")).toHaveLength(1));
    release();
    const [one, two] = await Promise.all([first, second]);
    expect([one.status, two.status]).toStrictEqual(["ok", "ok"]);
    expect(w.reads("runCheckCommand")).toHaveLength(1);
    expect(results()).toHaveLength(1);
  });

  it("состояние рабочей копии не читается — blocked: доказывать нечего", async () => {
    ready();
    w.host.state = null;
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(results()).toEqual([{ result: "blocked", reason: "workspace_unavailable", proven: 0 }]);
  });

  it("рабочей копии на host попытки нет — команды не запускаются", async () => {
    ready();
    w.host.environment = { hostId: "h2", path: "/w/t1" };
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect([w.reads("runCheckCommand"), w.reads("workspaceState")]).toStrictEqual([[], []]);
    expect(results()).toEqual([{ result: "blocked", reason: "workspace_unavailable", proven: 0 }]);
  });

  it("команды идут по очереди, файловые критерии читаются после них", async () => {
    expect(command("npm run build")).toMatchObject({ status: "ok" });
    expect(command("npm test")).toMatchObject({ status: "ok" });
    expect(w.add()).toMatchObject({ status: "ok" });
    w.submit();
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(w.calls.map((call) => call.method).filter((method) => ["runCheckCommand", "workspaceState", "files.read"].includes(method)))
      .toStrictEqual(["runCheckCommand", "runCheckCommand", "workspaceState", "files.read"]);
    expect(w.reads("runCheckCommand").map((call) => call["command"])).toStrictEqual(["npm run build", "npm test"]);
    expect(results()).toMatchObject([{ result: "pass" }, { result: "pass" }, { result: "pass" }]);
  });

  it("отклонённая до чтений команда host не трогает", async () => {
    command();
    expect(await w.verify({}, OWNER)).toMatchObject({ status: "rejected", error: { code: "task_not_in_review" } });
    expect(w.calls).toStrictEqual([]);
  });
});

describe("свежесть перед приёмкой", () => {
  const run: CommandRun = { command: COMMAND, exitCode: 0, timedOut: false, tail: "", durationMs: 1 };
  const observed = (state: string | null, over: Partial<CheckObservation> = {}) => (id: string) =>
    w.observe(id, {}, { workspace: state, criteria: w.criteria().map((c) => ({ criterionId: c.id, version: c.version, path: "", read: null, run })), ...over });

  it("кандидат запуска — состояние копии: другое состояние даёт другого кандидата", async () => {
    const { candidateOf } = await import("../src/core/quality/file-check.ts");
    ready();
    const of = (state: string | null) => candidateOf(observed(state)("c1"));
    expect([of("git:a:1") === of("git:a:1"), of("git:a:1") === of("git:a:2"), of(null)]).toStrictEqual([true, false, null]);
  });

  it("приёмка читает только состояние копии, команд не запускает; изменённая после проверки копия не принимается", async () => {
    w.close();
    const world = withHistory(checkWorld({ register: acceptanceOperations }));
    w = world;
    expect(command()).toMatchObject({ status: "ok" });
    expect(world.submitted()).toMatchObject({ status: "ok" });
    expect(await w.verify()).toMatchObject({ status: "ok" });
    expect(world.command("review.verify", { result: "pass" })).toMatchObject({ status: "ok" });
    const accept = async () => {
      w.calls.length = 0;
      const shown_mark = w.k.uow.read((rd) => shownMark(rd, "t1"));
      const body = w.envelope("task.accept", { shown_mark }, { scope: SCOPE });
      return w.prepare.execute(body, w.k.evidence(OWNER, body));
    };
    w.host.state = `git:${"c".repeat(40)}:${"0".repeat(64)}`;
    expect(await accept()).toMatchObject({ status: "rejected", error: { code: "acceptance_candidate_changed" } });
    w.host.state = `git:${"a".repeat(40)}:${"0".repeat(64)}`;
    expect(await accept()).toMatchObject({ status: "ok" });
    expect(w.reads("runCheckCommand")).toStrictEqual([]);
    expect(w.reads("workspaceState")).toStrictEqual([{ hostId: "h1", cwd: "/w/t1" }]);
  });
});

describe("право на check.run", () => {
  it("владелец и автоматизация; агент — нет", () => {
    expect([...actionSubjects("check.run")]).toStrictEqual(["user", "automation"]);
  });
});
