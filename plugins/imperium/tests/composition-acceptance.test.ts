// P7-06, P7-06b, D946: сквозная приёмка через настоящий корень и `execute` — пуск → отчёт → сдача в проверку → запуск
// проверки → подтверждение → `task.accept` → «Принято». Загрузчик права, граница, история и хранилище настоящие; двойники —
// только хост BB и криптография владельца.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { booted, REPORT, seed, unloadWorlds, type World } from "./support/root-world.ts";
import { stepCommand, stepOf, type StepId } from "../src/ui/s1/step-table.ts";
import { launchesHeld, ownerReadyOf, taskSeen } from "../src/ui/s1/task-facts.ts";
import { checkPrepare } from "../src/composition/checks.ts";
import { launchPrepare } from "../src/composition/launch.ts";
import { nodeIdentity } from "../src/composition/node-local.ts";
import type { CommandEnvelope } from "../src/core/application/envelope.ts";
import { shownPayload } from "./support/shown-payload.ts";

afterAll(() => disposeStorageHosts());
afterEach(unloadWorlds);

/** До сдачи в проверку — только настоящими командами: допуск узла, критерий, пуск, снятие удержания, отчёт и переход. */
async function submitted(t: World): Promise<string> {
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  const owner = (name: string, payload: unknown, over: Partial<CommandEnvelope> = {}) => {
    const body = t.envelope(name, payload, over);
    return t.application().execute(body, t.signed(body));
  };
  seed(t);
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
  const criterion = { change: "edit", criterion_id: "cr-t1", check: { path: "REPORT.md", expect: { kind: "contains", value: "Готово" } } };
  expect(owner("criteria.modify", criterion, { expected_rev: t.rev() })).toMatchObject({ status: "ok" });
  const launch = t.envelope("attempt.start", {}, { scope: { task: "t1" }, expected_rev: t.rev() });
  expect(await launchPrepare.execute(launch, t.signed(launch))).toMatchObject({ status: "ok" });
  await t.imperium.tick();
  await t.imperium.tick();
  const { thread_id: threadId } = t.port.get<{ thread_id: string }>("SELECT thread_id FROM execution_attempt")!;
  const executor = (name: string, payload: unknown, scope = { task: "t1" }) => t.application().execute(t.envelope(name, payload, { scope }), t.tool(threadId));
  expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
  expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
  expect(t.phase()).toBe("review");
  return threadId;
}

describe("приёмка через настоящий корень", () => {
  it("пуск → отчёт → сдача → проверка → подтверждение → task.accept → accepted", async () => {
    const t = await booted();
    await submitted(t);
    const run = async (name: string) => {
      const body = t.envelope(name, name === "task.accept" ? shownPayload(t.port) : {}, { expected_rev: t.rev() });
      return checkPrepare.execute(body, t.signed(body));
    };
    const verify = () => {
      const body = t.envelope("review.verify", { result: "pass" }, { expected_rev: t.rev() });
      return t.application().execute(body, t.signed(body));
    };
    const refused = (code: string) => ({ status: "rejected", error: { code } });

    expect(await run("check.run")).toMatchObject({ status: "ok" });
    expect(t.port.all("SELECT result FROM check_result")).toEqual([{ result: "pass" }]);
    // Без подтверждения по этому запуску приёмка — неполнота качества.
    expect(await run("task.accept")).toMatchObject(refused("acceptance_requires_review"));
    expect(verify()).toMatchObject({ status: "ok" });
    // Файл изменён после проверки: принять прежнюю проверку нельзя.
    t.files[REPORT] = "Черновик";
    expect(await run("task.accept")).toMatchObject(refused("acceptance_candidate_changed"));
    t.files[REPORT] = "Готово: отчёт";
    expect([t.phase(), t.port.all("SELECT 1 FROM acceptance")]).toEqual(["review", []]);

    expect(await run("task.accept")).toMatchObject({ status: "ok" });
    expect(t.phase()).toBe("accepted");
    expect(t.port.all("SELECT task_id, result FROM acceptance")).toEqual([{ task_id: "t1", result: "pass" }]);
    expect(t.port.all("SELECT subject_kind, run_no FROM check_run_basis ORDER BY subject_kind")).toEqual([{ subject_kind: "acceptance", run_no: 1 }, { subject_kind: "review", run_no: 1 }]);
  });

  it("без критерия: пуск → отчёт → сдача → владелец принимает, пометка в записи, на доске и в чтении задачи (D1184)", async () => {
    const t = await booted();
    await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
    const owner = (name: string, payload: unknown, over: Partial<CommandEnvelope> = {}) => {
      const body = t.envelope(name, payload, over);
      return t.application().execute(body, t.signed(body));
    };
    seed(t);
    await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
    const panel = { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal };
    const read = async <T>(name: string, input: object) => ((await t.h.rpc[name]!(input, panel)) as { value: T }).value;
    const task = owner("task.create", { title: "Без критерия" }, { scope: { project: "p1", campaign: "c1" } }).entity_refs[0]!.id;
    const rev = () => t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [task])!.rev;
    const mine = (name: string, payload: unknown, scope: CommandEnvelope["scope"] = { task }) => {
      const body = t.envelope(name, payload, { scope, expected_rev: rev() });
      const run = name === "attempt.start" ? launchPrepare.execute : checkPrepare.execute;
      return run(body, t.signed(body));
    };
    expect(await mine("task.transition", { to: "analysis" })).toMatchObject({ status: "ok" });
    expect(await mine("task.transition", { to: "ready" })).toMatchObject({ status: "ok" });
    expect(await mine("task.assign", { profile_revision_id: "pr-live", assignee_node_id: t.nodeId, assignee_host_id: "h1" })).toMatchObject({ status: "ok" });
    expect(await mine("attempt.start", {})).toMatchObject({ status: "ok" });
    await t.imperium.tick();
    await t.imperium.tick();
    const { thread_id: threadId } = t.port.get<{ thread_id: string }>("SELECT thread_id FROM execution_attempt WHERE task_id = ?", [task])!;
    const executor = (name: string, payload: unknown) => t.application().execute(t.envelope(name, payload, { scope: { task } }), t.tool(threadId));
    expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });

    const row = async () => (await read<{ tasks: { taskId: string; phase: string; withoutCheck?: boolean }[] }>("view.board", {})).tasks.find((one) => one.taskId === task)!;
    const seen = async () => taskSeen(await read("view.task", { taskId: task }))!;
    expect(await row()).toMatchObject({ phase: "review", withoutCheck: true });
    // Шагов проверки у такой задачи нет: сразу приёмка.
    expect(stepOf({ ...(await seen()), ownerReady: true, held: false, launchGate: null })).toStrictEqual({ kind: "button", id: "accept" });

    const { name, scope, expectedRev, payload } = stepCommand("accept", (await seen()).target);
    const body = t.envelope(name, payload, { scope, expected_rev: expectedRev });
    expect(await checkPrepare.execute(body, t.signed(body))).toMatchObject({ status: "ok" });
    expect(await row()).toMatchObject({ phase: "accepted", withoutCheck: true });
    expect((await read<{ acceptance: unknown[] }>("view.task", { taskId: task })).acceptance).toMatchObject([{ result: "pass", withoutCheck: true }]);
    expect((await seen()).acceptedUnchecked).toBe(true);
    expect(t.port.all("SELECT 1 FROM check_run")).toEqual([]);
  });

  it("кнопка шага по настоящим чтениям доводит новую задачу от «Входящих» до «Принято» (P4-14)", async () => {
    const t = await booted();
    await submitted(t);
    const panel = { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal };
    const read = async (name: string, input: object) => ((await t.h.rpc[name]!(input, panel)) as { value: unknown }).value;
    const owner = (name: string, payload: unknown, over: Partial<CommandEnvelope>) => {
      const body = t.envelope(name, payload, over);
      return t.application().execute(body, t.signed(body));
    };
    const send = async (step: StepId, task: string, input?: unknown) => {
      const seen = taskSeen(await read("view.task", { taskId: task }))!;
      const { name, scope, expectedRev, payload } = stepCommand(step, seen.target, input);
      const body = t.envelope(name, payload, { scope, expected_rev: expectedRev });
      const run = name === "attempt.start" ? launchPrepare.execute : checkPrepare.execute;
      return run(body, t.signed(body));
    };
    const step = async (task: string) => {
      const diagnostics = await read("view.diagnostics", { nodeId: t.nodeId });
      const owner = { ownerReady: ownerReadyOf(diagnostics), held: launchesHeld(diagnostics) };
      return stepOf({ ...taskSeen(await read("view.task", { taskId: task }))!, ...owner, launchGate: { allowed: true, reason: null } });
    };
    const states = async (task: string) => taskSeen(await read("view.task", { taskId: task }))!.criteria;

    // Задача на проверке: проверка, подтверждение и приёмка — по таблице.
    expect(await step("t1")).toStrictEqual({ kind: "button", id: "check" });
    expect(await states("t1")).toStrictEqual([expect.objectContaining({ id: "cr-t1", state: "unchecked" })]);
    // Провалившаяся проверка: сразу «Проверить снова», а чтение называет команду и причину.
    t.files[REPORT] = "Черновик";
    expect(await send("check", "t1")).toMatchObject({ status: "ok" });
    expect(await step("t1")).toStrictEqual({ kind: "button", id: "recheck" });
    expect(taskSeen(await read("view.task", { taskId: "t1" }))!.report).toStrictEqual({
      runNo: 1, complete: true, items: [{ criterionId: "cr-t1", command: "file-check contains REPORT.md", reason: "text_missing" }],
    });
    t.files[REPORT] = "Готово: отчёт";
    expect(await send("recheck", "t1")).toMatchObject({ status: "ok" });
    expect(await step("t1")).toStrictEqual({ kind: "button", id: "verify" });
    expect(await states("t1")).toStrictEqual([expect.objectContaining({ id: "cr-t1", state: "passed" })]);
    expect(await send("verify", "t1")).toMatchObject({ status: "ok" });
    expect(await step("t1")).toStrictEqual({ kind: "button", id: "accept" });
    expect(await send("accept", "t1")).toMatchObject({ status: "ok" });
    expect(await step("t1")).toStrictEqual({ kind: "none" });

    // Новая задача: разбор, критерий, готовность, назначение и пуск — теми же телами.
    const created = owner("task.create", { title: "Вторая выгрузка" }, { scope: { project: "p1", campaign: "c1" } });
    const task = created.entity_refs[0]!.id;
    expect(await step(task)).toStrictEqual({ kind: "button", id: "analyze" });
    expect(await send("analyze", task)).toMatchObject({ status: "ok" });
    // Критерий необязателен (D1187): главный шаг — дальше, «Задать критерий» окно ставит рядом.
    expect(await step(task)).toStrictEqual({ kind: "button", id: "ready" });
    const criterion = { change: "add", text: "Отчёт есть", check: { path: "REPORT.md", expect: { kind: "exists" } } };
    expect(await send("criterion", task, criterion)).toMatchObject({ status: "ok" });
    expect(await step(task)).toStrictEqual({ kind: "button", id: "ready" });
    expect(await send("ready", task)).toMatchObject({ status: "ok" });
    expect(await step(task)).toStrictEqual({ kind: "button", id: "assign" });
    const assign = { profile_revision_id: "pr-live", assignee_node_id: t.nodeId, assignee_host_id: "h1" };
    expect(await send("assign", task, assign)).toMatchObject({ status: "ok" });
    expect(await step(task)).toStrictEqual({ kind: "button", id: "launch" });
    // Приёмка первой задачи освободила единственное место исполнителя (D1047): предел поднимать не нужно.
    expect(await send("launch", task)).toMatchObject({ status: "ok" });
  });

  it("остановка, возврат в работу, «Запустить снова» пускает ту же попытку (D1046)", async () => {
    const t = await booted();
    const threadId = await submitted(t);
    const panel = { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal };
    const read = async (name: string, input: object) => ((await t.h.rpc[name]!(input, panel)) as { value: unknown }).value;
    const owner = (name: string, payload: unknown, over: Partial<CommandEnvelope> = {}) => {
      const body = t.envelope(name, payload, { expected_rev: t.rev(), ...over });
      return t.application().execute(body, t.signed(body));
    };
    const attempts = () => t.port.all<{ id: string; execution_state: string }>("SELECT id, execution_state FROM execution_attempt ORDER BY attempt_no");
    const step = async () => {
      const diagnostics = await read("view.diagnostics", { nodeId: t.nodeId });
      const owner = { ownerReady: ownerReadyOf(diagnostics), held: launchesHeld(diagnostics) };
      const gate = (await read("view.launch_gate", { taskId: "t1" })) as { allowed: boolean; reason: string | null };
      return stepOf({ ...taskSeen(await read("view.task", { taskId: "t1" }))!, ...owner, launchGate: gate });
    };

    const [first] = attempts();
    expect(owner("request_stop", { attempt_id: first!.id }, { scope: { task: "t1" } })).toMatchObject({ status: "ok" });
    await t.imperium.tick();
    // Остановку доказывает сверка; читает тред событие конца хода, и после него тред простаивает (T1552: пока он
    // «останавливается», рядом с ним не пускают).
    t.h.fake.controls.confirmStop(threadId);
    await t.h.settle(threadId);
    await vi.waitFor(() => expect(attempts()[0]!.execution_state).toBe("stopped"));
    expect(owner("task.transition", { to: "work" })).toMatchObject({ status: "ok" });
    const returned = attempts()[1]!;
    expect([t.phase(), returned.execution_state]).toEqual(["work", "queued"]);

    expect(await step()).toStrictEqual({ kind: "button", id: "relaunch" });
    const seen = taskSeen(await read("view.task", { taskId: "t1" }))!;
    const { name, scope, expectedRev, payload } = stepCommand("relaunch", seen.target);
    const body = t.envelope(name, payload, { scope, expected_rev: expectedRev });
    expect(await launchPrepare.execute(body, t.signed(body))).toMatchObject({ status: "ok" });
    // Ушла та же попытка возврата: новой строки нет, запись пуска — на ней, и из ожидания она вышла вместе с намерением.
    expect(attempts().map((a) => [a.id, a.execution_state])).toStrictEqual([[first!.id, "stopped"], [returned.id, "dispatching"]]);
    expect(t.port.all("SELECT 1 FROM remote_dispatch WHERE attempt_id = ?", [returned.id])).not.toHaveLength(0);
    // Треда ещё нет — «Запуск отправлен»; создал его диспетчер — «тред создан»: «работает» только по доказательству (D1147).
    expect(await step()).toStrictEqual({ kind: "launchSent" });
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(await step()).toStrictEqual({ kind: "threadStarted" });
    });
    const row = async () => ((await t.h.rpc["view.board"]!({}, panel)) as { value: { tasks: { taskId: string; attempt: object }[] } }).value
      .tasks.find((one) => one.taskId === "t1")!.attempt;
    expect(await row()).toMatchObject({ executionState: "dispatching", awaitingAction: true, inFlight: true });
    const { thread_id: again } = t.port.get<{ thread_id: string }>("SELECT thread_id FROM execution_attempt WHERE id = ?", [returned.id])!;
    const report = t.envelope("result.report", { result: "pass", summary: "Сделано снова" }, { scope: { task: "t1" } });
    expect(t.application().execute(report, t.tool(again))).toMatchObject({ status: "ok" });
    expect(await step()).toStrictEqual({ kind: "working" });
    expect(await row()).toStrictEqual(expect.not.objectContaining({ awaitingAction: true }));
    expect(await row()).toMatchObject({ executionState: "running" });
  });

  it("«подтверждено BB» — только по доказательству: чужая модель и отказ в остановке, пуск, снятый до отправки (D1047)", async () => {
    const t = await booted();
    await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
    const owner = (name: string, payload: unknown, over: Partial<CommandEnvelope> = {}) => {
      const body = t.envelope(name, payload, over);
      return t.application().execute(body, t.signed(body));
    };
    seed(t);
    await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
    const panel = { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal };
    const seen = async () => taskSeen(((await t.h.rpc["view.task"]!({ taskId: "t1" }, panel)) as { value: unknown }).value)!;
    const launch = async () => {
      const body = t.envelope("attempt.start", {}, { scope: { task: "t1" }, expected_rev: t.rev() });
      expect(await launchPrepare.execute(body, t.signed(body))).toMatchObject({ status: "ok" });
    };
    expect(owner("criteria.modify", { change: "edit", criterion_id: "cr-t1", check: { path: "REPORT.md", expect: { kind: "exists" } } }, { expected_rev: t.rev() }))
      .toMatchObject({ status: "ok" });
    await launch();
    // Удержание не снято: намерение пуска не отправлено, и остановка его снимает — треда не было.
    const first = (await seen()).attemptId!;
    expect(owner("request_stop", { attempt_id: first }, { scope: { task: "t1" }, expected_rev: t.rev() })).toMatchObject({ status: "ok" });
    expect(await seen()).toMatchObject({ attempt: "failed_infra", stopProven: false, withdrawn: true });
    const row = async () => ((await t.h.rpc["view.board"]!({}, panel)) as { value: { tasks: { taskId: string; attempt: object }[] } }).value
      .tasks.find((one) => one.taskId === "t1")!.attempt;
    expect(await row()).toMatchObject({ executionState: "failed_infra", withdrawn: true });
    expect(t.h.fake.calls.filter((call) => call.method === "threads.stop")).toHaveLength(0);

    // Тред отвечает чужой моделью, а остановку хост отклоняет: попытка «stopped», но тред жив.
    t.h.faults.model = "claude-opus-5-5";
    t.h.faults.stopRefused = true;
    await launch();
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(t.port.all("SELECT 1 FROM event WHERE action = 'dispatch.model_mismatch'")).toHaveLength(1);
    });
    await t.imperium.tick();
    expect(t.port.all("SELECT state FROM outbox WHERE kind = 'thread.stop'")).toEqual([{ state: "failed" }]);
    expect(await seen()).toMatchObject({ attempt: "stopped", stopProven: false, threadId: expect.any(String) });
    // Блокировка та же, что у недоступной модели, — доска отличает чужую по записи пуска (T1528-r2).
    expect((await row()) as object).toMatchObject({ executionState: "stopped", stopUnproven: true, modelMismatch: true });
    // Повторную остановку сервер принимает, но хосту ничего не шлёт: поэтому окно не даёт кнопку, а называет тред.
    const again = (await seen()).attemptId!;
    expect(owner("request_stop", { attempt_id: again }, { scope: { task: "t1" }, expected_rev: t.rev() })).toMatchObject({ status: "ok" });
    await t.imperium.tick();
    expect(t.port.all("SELECT state, attempts FROM outbox WHERE kind = 'thread.stop'")).toEqual([{ state: "failed", attempts: 1 }]);
  });
});

