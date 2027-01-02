// К8 (T1575): решения надзора на настоящей базе. Треды хоста и часы подставляет тест — здесь проверяется, что пишется на
// карточку и заявку.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedLaunchWorld } from "../../../../tests/support/launch-world.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { enqueue } from "../../storage/outbox.ts";
import { saveIntroduction } from "../../storage/pipeline-introduction.ts";
import { recordSpecialist } from "../../storage/pipeline-specialist.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork, type Tx, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { addCard, createRun, patchCard, patchRun, readCard, readRun, saveVersion, setRunState, startRun } from "./store.ts";
import type { RunState, WaitReason } from "./types.ts";
import { rememberedEnvironment } from "./thread-environment.ts";
import { limitedProviders, recordProviderSubmission, temporaryLimit } from "../../storage/provider-limits.ts";
import { relaunchWork, supervise, superviseManual, type ThreadSeen, type WatchPorts } from "./watch.ts";
import { pipelineRunsPort } from "./run-port.ts";
import { createOutboxRepository } from "../../storage/outbox.ts";
import { refusalBeforeCall } from "../dispatcher/dispatch-intent.ts";
import { manualAttention } from "../../storage/reminders.ts";
import { occupiedPlaces } from "../dispatch/launch.ts";
import { readCardFacts } from "./facts.ts";
import { freezeNew } from "../stop/freeze.ts";
import { unfreeze } from "../stop/thaw.ts";
import { closeAbandonedAttempts } from "./abandoned-attempts.ts";
import { startWorkSampling } from "./work-time.ts";

const SONNET = { provider_id: "claude-code", model_id: "claude-sonnet-5-6" };
const OPUS = { provider_id: "claude-code", model_id: "claude-opus-5-6" };
const STAGE = {
  key: "a", title: "Требования", kind: "agent" as const, roles: [{ role: "role-dev", model: SONNET }], permissionMode: "full" as const,
  parallel: 1, verify: [{ kind: "agent" as const, role: "role-rev", model: OPUS }], waitOwner: false, returns: 3, cardMinutes: 60,
};
const DEFINITION = { stages: [STAGE, { key: "o", title: "Приёмка", kind: "owner" as const }], limits: { cards: 10, runHours: 12 } };
const MINUTE = 60_000;

let st: TestStorage;
let uow: UnitOfWork;
let clock: number;
let hosted: Record<string, ThreadSeen | undefined>;
let ids: number;
let deliveryVisible: boolean;

const run = <T>(fn: (tx: Tx) => T): T => {
  const done = uow.run(fn);
  if (!done.ok) throw new Error(`${done.error.code}/${done.error.reason}`);
  return done.value;
};
const exec = (sql: string, params: readonly (string | number | null)[] = []) => run((tx) => void tx.run(sql, params));
const by = () => ({ actor: "owner", now: clock });

const ports = (): WatchPorts => ({
  uow, nodeId: "n1", now: () => clock, newId: () => `01930000-0000-7000-8000-${String(++ids).padStart(12, "0")}`, pin: () => undefined,
  thread: async (id) => hosted[id], lastText: async () => "Жду сборку",
  reminderDeliveredAt: async (_id, outboxId) => deliveryVisible
    ? st.port.get<{ at: number }>("SELECT updated_at AS at FROM outbox WHERE id = ?", [outboxId])?.at
    : undefined,
});
const pass = () => supervise(ports(), "c1");

beforeEach(() => {
  st = createTestStorage();
  runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 });
  uow = createUnitOfWork(st.port, () => null);
  clock = 1_000_000;
  hosted = {};
  ids = 0;
  deliveryVisible = true;
  run((tx) => {
    seedLaunchWorld(tx);
    saveVersion(tx, { id: "pl", name: "Мой", definition: DEFINITION, base_version: 0 }, by());
    createRun(tx, { campaign_id: "c1", pipeline_id: "pl", branch: "imperium/c1" }, by());
    startRun(tx, "c1", by());
  });
});
afterEach(() => st.close());

/** Карточка с пущенной попыткой: задача в `work`, тред `th-<задача>` занят. */
function card(task: string, over: { kind?: "work" | "verify"; subject?: string; phase?: string; state?: string; campaign?: string } = {}): void {
  const { kind = "work", subject = null, phase = "work", state = "running", campaign = "c1" } = over;
  exec("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES (?, ?, 'p1', ?, ?, 'runnable', 1, 1, 1, 'seed')", [task, campaign, task, phase]);
  exec("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, assignee_host_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES (?, ?, 'pr1', 'n1', 'h1', '{}', 'active', 1, 1, 1, 'seed')", [`as-${task}`, task]);
  exec("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, thread_id, provider_id, created_at, updated_at, created_by) VALUES (?, ?, ?, 1, 'n1', 'h1', 1, 1, ?, ?, 'claude-code', 1, 1, 'seed')", [`at-${task}`, task, `as-${task}`, state, `th-${task}`]);
  exec("UPDATE task SET current_attempt_id = ?, current_assignment_id = ? WHERE id = ?", [`at-${task}`, `as-${task}`, task]);
  run((tx) => addCard(tx, {
    task_id: task, campaign_id: campaign, stage_key: "a", kind, plan_key: kind === "work" ? task : null, role: kind === "verify" ? "role-rev" : "role-dev", label: null, what: null,
    commands: null, subject_task_id: subject, step: kind === "verify" ? 0 : null, round: 1,
  }, by()));
  hosted[`th-${task}`] = { status: "busy", asking: false };
}
const see = (task: string, status: ThreadSeen["status"], over: Partial<ThreadSeen> = {}) => void (hosted[`th-${task}`] = { status, asking: false, ...over });
const read = (task: string) => readCard(st.port, task)!;
const state = () => readRun(st.port, "c1")!;
const phase = (task: string, to: string) => exec("UPDATE task SET phase = ?, rev = rev + 1 WHERE id = ?", [to, task]);
const runState = (to: RunState) => run((tx) => setRunState(tx, "c1", to, by()));
/** Вопрос надзора на карточке, заявка ждёт только карточки. */
function marked(task: string, reason: WaitReason, params: Record<string, string> = {}): void {
  run((tx) => patchCard(tx, task, { asked_round: 1, wait_reason: reason, wait_params: params, wait_since: clock }, by()));
  run((tx) => patchRun(tx, "c1", { wait_reason: "cards_waiting", wait_params: { cards: 1 }, wait_since: clock }, by()));
  runState("waiting_owner");
}
const repeatCard = (task: string) => run((tx) => {
  const planned = pipelineRunsPort.answer(tx, "c1", task, null);
  if (!planned.ok) throw new Error(planned.code);
  for (const action of planned.actions) {
    if (action.kind === "unmark" || action.kind === "listen") pipelineRunsPort.markCard(tx, action, by());
    else if (action.kind === "relaunch") expect(relaunchWork(tx, ports(), action.task_id)).toBe(true);
    else throw new Error(action.kind);
  }
  pipelineRunsPort.answered(tx, "c1", by());
});
const verdict = (task: string) => exec("UPDATE pipeline_card SET verdict = 'pass', verdict_at = 1 WHERE task_id = ?", [task]);

it("сорвавшийся заход специалиста останавливается и оставляет один вопрос без перепуска", async () => {
  card("w1");
  run((tx) => recordSpecialist(tx, {
    taskId: "w1", round: 1, attemptId: "at-w1", assignmentId: "as-w1",
    previousAttempt: "old-at", previousAssignment: "old-as", previousProfile: "old-profile",
    packet: { schema: 1, cause: "verdict", head: "a".repeat(40), base: "b".repeat(40), runHead: "c".repeat(40), facts: "Не прошёл пустой случай" },
  }, clock));
  see("w1", "failed", { failure: "provider" });
  await pass();
  expect(read("w1")).toMatchObject({
    round: 1, returns: 0, wait_reason: "thread_failed", wait_since: 1_000_000,
    wait_params: { specialist: "Официо Ассасинорум · 1 из 1", tried: "Проверяющий вернул работу", specialist_thread: "th-w1" },
  });
  clock += 60 * MINUTE;
  await pass();
  await pass();
  expect(read("w1")).toMatchObject({ wait_reason: "thread_failed", wait_since: 1_000_000 });
  expect(st.port.all("SELECT id, execution_state FROM execution_attempt WHERE task_id = 'w1'"))
    .toEqual([{ id: "at-w1", execution_state: "failed_infra" }]);
  expect(st.port.all("SELECT dedupe_key FROM outbox WHERE kind = 'thread.stop'"))
    .toEqual([{ dedupe_key: "watch.stop:at-w1" }]);
});

describe("снятая работа без живого треда", () => {
  it("закрывает очередь без записи пуска и удалённый тред, сохраняя живой и непрочитанный", async () => {
    card("queued", { state: "stop_requested", kind: "verify" });
    card("deleted");
    card("active");
    card("unread");
    card("archived");
    exec("UPDATE execution_attempt SET thread_id = NULL WHERE task_id = 'queued'");
    see("deleted", "gone", { deleted: true });
    see("archived", "gone");
    delete hosted["th-unread"];
    runState("stopped");
    await closeAbandonedAttempts(ports());
    await closeAbandonedAttempts(ports());
    expect(st.port.all("SELECT task_id, execution_state, rev FROM execution_attempt ORDER BY task_id")).toEqual([
      { task_id: "active", execution_state: "running", rev: 1 },
      { task_id: "archived", execution_state: "running", rev: 1 },
      { task_id: "deleted", execution_state: "stopped", rev: 2 },
      { task_id: "queued", execution_state: "stopped", rev: 2 },
      { task_id: "unread", execution_state: "running", rev: 1 },
    ]);
  });

  it("у идущей заявки закрывает только снятую карточку", async () => {
    card("removed", { state: "queued", phase: "cancelled" });
    card("ongoing", { state: "queued" });
    exec("UPDATE execution_attempt SET thread_id = NULL");
    await closeAbandonedAttempts(ports());
    expect(st.port.all("SELECT task_id, execution_state FROM execution_attempt ORDER BY task_id")).toEqual([
      { task_id: "ongoing", execution_state: "queued" },
      { task_id: "removed", execution_state: "superseded" },
    ]);
  });
});

describe("работа сдана раньше, чем надзор увидел ответ", () => {
  it("автор запросил разрешение после сдачи — вопрос держится до ответа или конца хода", async () => {
    card("w1", { phase: "review" });
    see("w1", "busy", { asking: true });
    await pass();
    expect(read("w1")).toMatchObject({ asked_round: 1, wait_reason: "permission_pending" });
    await pass();
    expect(read("w1")).toMatchObject({ asked_round: 1, wait_reason: "permission_pending" });
    see("w1", "busy");
    await pass();
    expect(read("w1")).toMatchObject({ asked_round: null, wait_reason: null });
    see("w1", "idle", { asking: true });
    await pass();
    expect(read("w1")).toMatchObject({ asked_round: 1, wait_reason: "permission_pending" });
    see("w1", "idle");
    await pass();
    expect(read("w1")).toMatchObject({ asked_round: null, wait_reason: null });
    expect(attempts("w1")).toBe(1);
  });

  it.each(["permission_pending", "silent", "thread_failed"] as const)("автор сдал при вопросе %s — вопрос снят, заявка идёт", async (reason) => {
    card("w1");
    marked("w1", reason);
    phase("w1", "review");
    see("w1", "idle");
    await pass();
    expect(read("w1")).toMatchObject({ asked_round: null, wait_reason: null });
    expect(state()).toMatchObject({ state: "running", wait_reason: null });
  });

  it("проверяющий после вердикта ждёт разрешения — вопрос виден до ответа", async () => {
    card("w1", { phase: "review" });
    card("v1", { kind: "verify", subject: "w1" });
    verdict("v1");
    see("v1", "idle", { asking: true });
    await pass();
    expect(read("w1")).toMatchObject({ asked_round: 1, wait_reason: "permission_pending", wait_params: { task: "v1" } });
    await pass();
    expect(read("w1").wait_reason).toBe("permission_pending");
    see("v1", "idle");
    await pass();
    expect(read("w1").wait_reason).toBeNull();
    expect(attempts("v1")).toBe(1);
  });

  it("проверяющий вынес вердикт при своём вопросе — пометка на предмете снята", async () => {
    card("w1", { phase: "review" });
    card("v1", { kind: "verify", subject: "w1" });
    marked("w1", "permission_pending", { task: "v1" });
    verdict("v1");
    await pass();
    expect(read("w1")).toMatchObject({ asked_round: null, wait_reason: null });
    expect(state()).toMatchObject({ state: "running" });
  });

  it("вопрос по другой причине у сданной карточки остаётся", async () => {
    card("w1", { phase: "review" });
    marked("w1", "returns_exceeded");
    await pass();
    expect(read("w1")).toMatchObject({ asked_round: 1, wait_reason: "returns_exceeded" });
    expect(state()).toMatchObject({ state: "waiting_owner" });
  });
});

const intents = () => st.port.all<{ kind: string; payload: string }>("SELECT kind, payload_json AS payload FROM outbox ORDER BY rowid").map((row) => [row.kind, JSON.parse(row.payload).threadId]);
const attempts = (task: string) => st.port.all("SELECT 1 FROM execution_attempt WHERE task_id = ?", [task]).length;

describe("отдельная задача под общим надзором", () => {
  function manual() {
    card("manual");
    exec("DELETE FROM pipeline_card WHERE task_id = 'manual'");
    exec("UPDATE execution_attempt SET thread_node_id = 'n1' WHERE id = 'at-manual'");
  }

  it("очередь BB не считается молчанием; после хода уходит одно напоминание, потом появляется статус", async () => {
    manual();
    see("manual", "idle", { queued: true });
    await superviseManual(ports());
    clock += 600_000;
    await superviseManual(ports());
    expect(manualAttention(st.port, "at-manual")).toBeUndefined();
    expect(intents()).toEqual([]);
    see("manual", "idle");
    await superviseManual(ports());
    clock += 60_000;
    await superviseManual(ports());
    expect(intents()).toEqual([["thread.send", "th-manual"]]);
    exec("UPDATE outbox SET state = 'done', updated_at = ? WHERE kind = 'thread.send'", [clock]);
    clock += 60_000;
    expect(await superviseManual(ports())).toEqual(["manual"]);
    expect(manualAttention(st.port, "at-manual")).toBe("silent");
    clock += 60_000;
    await superviseManual(ports());
    expect(intents()).toEqual([["thread.send", "th-manual"]]);
    see("manual", "busy");
    expect(await superviseManual(ports())).toEqual(["manual"]);
    expect(manualAttention(st.port, "at-manual")).toBeUndefined();
  });

  it("ошибка отдельной задачи видна владельцу без автоматического пуска и без вмешательства в карточку заявки", async () => {
    manual();
    card("pipeline");
    see("manual", "failed");
    see("pipeline", "failed");
    expect(await superviseManual(ports())).toEqual(["manual"]);
    expect(manualAttention(st.port, "at-manual")).toBe("failed");
    expect(manualAttention(st.port, "at-pipeline")).toBeUndefined();
    expect(attempts("manual")).toBe(1);
    expect(intents()).toEqual([]);
  });

  it.each([
    ["задачи", "UPDATE task SET availability = 'paused', block_reason = 'paused_by_owner' WHERE id = 'manual'", "UPDATE task SET availability = 'runnable', block_reason = NULL WHERE id = 'manual'"],
    ["кампании", "UPDATE campaign SET state = 'paused' WHERE id = 'c1'", "UPDATE campaign SET state = 'active' WHERE id = 'c1'"],
  ])("пауза %s сбрасывает срок молчания, даже если на ней прошла минута", async (_label, pause, resume) => {
    manual();
    see("manual", "idle");
    await superviseManual(ports());
    clock += 59_000;
    exec(pause);
    clock += 120_000;
    await superviseManual(ports());
    expect(manualAttention(st.port, "at-manual")).toBeUndefined();
    expect(intents()).toEqual([]);
    exec(resume);
    await superviseManual(ports());
    clock += 59_999;
    await superviseManual(ports());
    expect(intents()).toEqual([]);
    clock += 1;
    await superviseManual(ports());
    expect(intents()).toEqual([["thread.send", "th-manual"]]);
  });

  it("ошибка чтения вопросов не запускает отсчёт и не даёт отправить напоминание", async () => {
    manual();
    see("manual", "idle", { asking: undefined });
    await superviseManual(ports());
    clock += 60_000;
    await superviseManual(ports());
    expect(intents()).toEqual([]);
    expect(manualAttention(st.port, "at-manual")).toBeUndefined();
    see("manual", "idle");
    await superviseManual(ports());
    expect(intents()).toEqual([]);
  });

  it.each([
    ["занят", "busy", {}],
    ["держит сообщение в очереди", "idle", { queued: true }],
  ] as const)("прежняя метка молчания снимается, когда тред %s, хотя о вопросах узнать не удалось", async (_label, status, more) => {
    manual();
    see("manual", "idle");
    await superviseManual(ports());
    clock += 60_000;
    await superviseManual(ports());
    exec("UPDATE outbox SET state = 'done', updated_at = ? WHERE kind = 'thread.send'", [clock]);
    clock += 60_000;
    await superviseManual(ports());
    expect(manualAttention(st.port, "at-manual")).toBe("silent");
    see("manual", status, { ...more, asking: undefined });
    expect(await superviseManual(ports())).toEqual(["manual"]);
    expect(manualAttention(st.port, "at-manual")).toBeUndefined();
  });

  it("ожидающее и отменённое напоминания не доказывают молчание, срок идёт с доставки", async () => {
    manual();
    see("manual", "idle");
    await superviseManual(ports());
    clock += 60_000;
    await superviseManual(ports());
    clock += 60_000;
    await superviseManual(ports());
    expect(manualAttention(st.port, "at-manual")).toBeUndefined();
    expect(intents()).toEqual([["thread.send", "th-manual"]]);
    exec("UPDATE outbox SET state = 'cancelled', updated_at = ?", [clock]);
    clock += 60_000;
    await superviseManual(ports());
    expect(manualAttention(st.port, "at-manual")).toBeUndefined();
    expect(intents()).toHaveLength(2);
    clock += 120_000;
    exec("UPDATE outbox SET state = 'done', updated_at = ? WHERE state = 'pending'", [clock]);
    await superviseManual(ports());
    expect(manualAttention(st.port, "at-manual")).toBeUndefined();
    clock += 59_999;
    await superviseManual(ports());
    expect(manualAttention(st.port, "at-manual")).toBeUndefined();
    clock += 1;
    await superviseManual(ports());
    expect(manualAttention(st.port, "at-manual")).toBe("silent");
    expect(intents()).toHaveLength(2);
  });

  it("подтверждение помещения в очередь BB без события доставки не даёт молчания", async () => {
    manual();
    see("manual", "idle");
    await superviseManual(ports());
    clock += 60_000;
    await superviseManual(ports());
    exec("UPDATE outbox SET state = 'done', updated_at = ?", [clock]);
    deliveryVisible = false;
    clock += 120_000;
    await superviseManual(ports());
    expect(manualAttention(st.port, "at-manual")).toBeUndefined();
    expect(intents()).toEqual([["thread.send", "th-manual"]]);
  });

  it("выдача не отправляет поставленное в очередь напоминание, если задачу успели приостановить", async () => {
    manual();
    see("manual", "idle");
    await superviseManual(ports());
    clock += 60_000;
    await superviseManual(ports());
    const claimed = createOutboxRepository(uow).claim(clock, 1);
    if (!claimed.ok) throw new Error(claimed.error.code);
    const queued = claimed.value[0]!;
    exec("UPDATE campaign SET state = 'paused' WHERE id = 'c1'");
    expect(refusalBeforeCall(uow, queued, ports())).toBe("reminder_paused");
  });
});

describe("перепуск", () => {
  it("прежний тред останавливается раньше, чем заведён новый пуск", async () => {
    card("w1");
    see("w1", "failed");
    await pass();
    clock += MINUTE;
    await pass();
    expect(attempts("w1")).toBe(2);
    expect(intents()).toEqual([["thread.stop", "th-w1"]]);
  });
});

const HOUR = 60 * MINUTE;
const reminders = () => intents().filter(([kind]) => kind === "thread.send").length;

describe("срок активной работы карточки", () => {
  function cardWithMinute() {
    run((tx) => saveVersion(tx, { id: "pl", name: "Мой", definition: { ...DEFINITION, stages: [{ ...STAGE, cardMinutes: 1 }, DEFINITION.stages[1]!] }, base_version: 1 }, by()));
    exec("UPDATE pipeline_run SET version = 2 WHERE campaign_id = 'c1'");
    card("w1");
  }

  const deliver = () => exec("UPDATE outbox SET state = 'done', updated_at = ? WHERE kind = 'thread.send' AND state = 'pending'", [clock]);

  async function ticks(count: number, interval = MINUTE) {
    for (let tick = 0; tick < count; tick++) {
      clock += interval;
      await pass();
    }
  }

  it("перепускает замерший ход через двадцать минут, даже если его напоминание так и не доставлено", async () => {
    cardWithMinute();
    see("w1", "busy", { lastEventAt: 1_000_000 });
    await pass();
    await ticks(20);
    expect(attempts("w1")).toBe(1);
    expect(reminders()).toBe(1);
    await ticks(1, 59_999);
    expect(attempts("w1")).toBe(1);
    await ticks(1, 1);
    expect(attempts("w1")).toBe(2);
    expect(intents()).toContainEqual(["thread.stop", "th-w1"]);
  });

  it("поздняя доставка замершему ходу не переносит предел в двадцать минут", async () => {
    cardWithMinute();
    see("w1", "busy", { lastEventAt: 1_000_000 });
    await pass();
    await ticks(19);
    deliver();
    see("w1", "busy", { lastEventAt: 2_140_000 });
    await pass();
    await ticks(1);
    expect(attempts("w1")).toBe(1);
    await ticks(1);
    expect(attempts("w1")).toBe(2);
  });

  it("пауза и сон между тактами не съедают двадцать минут ожидания доставки", async () => {
    cardWithMinute();
    await pass();
    await ticks(11);
    runState("paused");
    await ticks(1, 3_600_000);
    runState("running");
    await pass();
    await ticks(1, 3_600_000);
    await ticks(9);
    await ticks(1, 59_999);
    expect(attempts("w1")).toBe(1);
    await ticks(1, 1);
    expect(attempts("w1")).toBe(2);
  });

  it("событие живой сборки даёт шестьдесят минут тишины вместо предела доставки", async () => {
    cardWithMinute();
    await pass();
    await ticks(20);
    see("w1", "busy", { lastEventAt: 2_200_000 });
    await pass();
    await ticks(59);
    await ticks(1, 59_999);
    expect(attempts("w1")).toBe(1);
    await ticks(1, 1);
    expect(attempts("w1")).toBe(2);
  });

  it("повтор после запроса разрешения начинает срок и напоминание заново", async () => {
    cardWithMinute();
    await pass();
    await ticks(1);
    see("w1", "busy", { asking: true });
    await pass();
    expect(read("w1").wait_reason).toBe("permission_pending");
    repeatCard("w1");
    see("w1", "busy");
    await pass();
    await ticks(1, 59_999);
    expect(reminders()).toBe(1);
    await ticks(1, 1);
    expect(read("w1")).toMatchObject({ reminded_round: 1, wait_reason: null });
    expect(reminders()).toBe(2);
  });

  it("перепускает через десять минут от подтверждённой доставки, даже если очередь задержала напоминание", async () => {
    cardWithMinute();
    await pass();
    await ticks(1);
    await ticks(11);
    expect(attempts("w1")).toBe(1);
    see("w1", "busy", { lastEventAt: clock - 10_000 });
    deliveryVisible = false;
    deliver();
    await pass();
    expect(attempts("w1")).toBe(1);
    clock += 23_000;
    exec("UPDATE outbox SET updated_at = ? WHERE kind = 'thread.send'", [clock]);
    clock += 17_000;
    deliveryVisible = true;
    await pass();
    await ticks(9);
    await ticks(1, 42_999);
    expect(attempts("w1")).toBe(1);
    await ticks(1, 1);
    expect(attempts("w1")).toBe(2);
  });

  it("исключает сон после перезапуска, разрыв чтений и перевод часов из активного срока", async () => {
    cardWithMinute();
    await pass();
    await ticks(1, 19_000);
    clock += 3_600_000;
    uow = createUnitOfWork(st.port, () => null);
    await pass();
    expect(reminders()).toBe(0);
    await ticks(1, -60_000);
    await ticks(1, 10_000);
    delete hosted["th-w1"];
    await ticks(1, 25_000);
    see("w1", "busy");
    await ticks(1, 22_000);
    await ticks(1, 30_999);
    expect(reminders()).toBe(0);
    await ticks(1, 1);
    expect(reminders()).toBe(1);
  });

  it("пауза после сна не записывает время сна как работу", async () => {
    cardWithMinute();
    await pass();
    await ticks(1, 20_000);
    clock += 120_001;
    runState("paused");
    clock += 3_600_000;
    runState("running");
    await pass();
    await ticks(1, 39_999);
    expect(reminders()).toBe(0);
    await ticks(1, 1);
    expect(reminders()).toBe(1);
  });

  it("быстрый перезапуск сохраняет накопленное время и отбрасывает старую точку отсчёта", async () => {
    cardWithMinute();
    exec("UPDATE execution_attempt SET thread_node_id = 'n1' WHERE task_id = 'w1'");
    await pass();
    await ticks(1, 21_000);
    clock += 50_000;
    uow = createUnitOfWork(st.port, () => null);
    run((tx) => startWorkSampling(tx, "n1", clock));
    await pass();
    await ticks(1, 38_999);
    expect(reminders()).toBe(0);
    await ticks(1, 1);
    expect(reminders()).toBe(1);
  });

  it("после исчерпания перепусков держит вопрос о сроке до ответа владельца", async () => {
    cardWithMinute();
    exec("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('watch:tries:w1:1', '3', 1, 1, 'seed')");
    await pass();
    await ticks(1);
    deliver();
    await pass();
    await ticks(10);
    const first = read("w1");
    expect(first).toMatchObject({ wait_reason: "thread_failed", wait_since: 1_660_000, wait_params: { text: "Истёк срок работы карточки" } });
    see("w1", "busy", { lastEventAt: 1_680_000 });
    await ticks(2);
    expect(read("w1")).toMatchObject({ wait_reason: "thread_failed", wait_since: 1_660_000 });
    failThread("w1", 1, { failure: "billing" });
    await ticks(1);
    expect(read("w1")).toMatchObject({ wait_reason: "thread_failed", wait_since: 1_660_000, wait_params: { text: "Истёк срок работы карточки" } });
    repeatCard("w1");
    expect(read("w1").wait_reason).toBeNull();
  });

  it("перепуск очищает отметку и начинает срок нового исполнителя с нуля", async () => {
    cardWithMinute();
    await pass();
    await ticks(1);
    deliver();
    await pass();
    await ticks(10);
    expect(attempts("w1")).toBe(2);
    expect(read("w1").reminded_round).toBeNull();
    relaunched("w1", 2);
    await pass();
    await ticks(1, 59_999);
    expect(reminders()).toBe(1);
    await ticks(1, 1);
    expect(reminders()).toBe(2);
  });

  it("срок стадии даёт напоминание занятому автору, затем перепуск и вопрос после исчерпания", async () => {
    cardWithMinute();
    for (const no of [1, 2, 3, 4]) {
      await pass();
      clock += 59_999;
      await pass();
      expect(reminders()).toBe(no - 1);
      clock += 1;
      await pass();
      expect(reminders()).toBe(no);
      expect(attempts("w1")).toBe(no);
      deliver();
      await pass();
      await ticks(10);
      if (no < 4) {
        expect(attempts("w1")).toBe(no + 1);
        relaunched("w1", no + 1);
      }
    }
    expect(read("w1")).toMatchObject({ wait_reason: "thread_failed" });
    expect(attempts("w1")).toBe(4);
  });

  it("ожидание лимита сохраняет отработанное время до новой попытки", async () => {
    cardWithMinute();
    await pass();
    clock += 30_000;
    await pass();
    failThread("w1", 1, { failure: "rate-limit" });
    await pass();
    expect(attempts("w1")).toBe(2);
    clock += 900_000;
    await pass();
    expect(reminders()).toBe(0);
    relaunched("w1", 2);
    await pass();
    clock += 29_999;
    await pass();
    expect(reminders()).toBe(0);
    clock += 1;
    await pass();
    expect(reminders()).toBe(1);
  });

  it("при ожидании лимита напоминание остаётся у прежнего исполнителя", async () => {
    cardWithMinute();
    await pass();
    await ticks(1);
    expect(read("w1").reminded_round).toBe(1);
    failThread("w1", 1, { failure: "rate-limit" });
    await pass();
    expect(attempts("w1")).toBe(2);
    expect(read("w1").reminded_round).toBeNull();
    relaunched("w1", 2);
    await pass();
    expect(reminders()).toBe(2);
  });

  it.each(["paused", "waiting_owner"] as const)("очередь и %s между тактами не съедают срок после перезапуска", async (waiting) => {
    cardWithMinute();
    see("w1", "busy", { queued: true });
    await pass();
    clock += 3_600_000;
    see("w1", "busy");
    await pass();
    clock += 30_000;
    runState(waiting);
    clock += 3_600_000;
    runState("running");
    uow = createUnitOfWork(st.port, () => null);
    await pass();
    clock += 29_999;
    await pass();
    expect(reminders()).toBe(0);
    clock += 1;
    await pass();
    expect(reminders()).toBe(1);
  });
});

describe("отсчёт молчания", () => {
  it("автору напоминают сразу, а владельцу задают вопрос через десять минут после доставки", async () => {
    card("w1");
    see("w1", "idle");
    await pass();
    expect(intents()).toEqual([["thread.send", "th-w1"]]);
    clock += 660_000;
    await pass();
    expect(read("w1").wait_reason).toBeNull();
    exec("UPDATE outbox SET state = 'done', updated_at = ? WHERE kind = 'thread.send'", [clock]);
    await pass();
    clock += 599_999;
    await pass();
    expect(read("w1").wait_reason).toBeNull();
    clock += 1;
    await pass();
    expect(read("w1")).toMatchObject({ wait_reason: "silent", reminded_round: 1 });
    expect(intents()).toEqual([["thread.send", "th-w1"]]);
  });

  it("на паузе не напоминают, при возобновлении напоминают сразу", async () => {
    card("w1");
    see("w1", "idle");
    runState("paused");
    await pass();
    expect(reminders()).toBe(0);
    runState("running");
    await pass();
    expect(reminders()).toBe(1);
  });

  it("после напоминания ход начался и кончился — срок считают от последнего события", async () => {
    card("w1");
    see("w1", "idle");
    await pass();
    exec("UPDATE outbox SET state = 'done', updated_at = ? WHERE kind = 'thread.send'", [clock]);
    await pass();
    clock += 600_000;
    see("w1", "idle", { lastEventAt: clock - 60_000 });
    await pass();
    expect(read("w1").wait_reason).toBeNull();
    clock += 540_000;
    await pass();
    expect(read("w1").wait_reason).toBe("silent");
    expect(reminders()).toBe(1);
  });

  it("тред останавливается — вопрос о молчании и отметка напоминания остаются", async () => {
    card("w1");
    marked("w1", "silent");
    run((tx) => patchCard(tx, "w1", { reminded_round: 1 }, by()));
    see("w1", "stopping");
    await pass();
    expect(read("w1")).toMatchObject({ wait_reason: "silent", reminded_round: 1 });
    expect(reminders()).toBe(0);
  });
});

const attemptState = (task: string, state: string) => exec("UPDATE execution_attempt SET execution_state = ? WHERE task_id = ?", [state, task]);
/** Пуск снят до отправки: попытка сорвалась, а команда отмечена отменённой. */
const withdrawn = (task: string) => {
  attemptState(task, "failed_infra");
  exec("INSERT INTO remote_dispatch (dispatch_id, cluster_id, assignment_id, attempt_id, epoch, fence_epoch, fence_attempt, correlation_id, payload_hash, side, state, last_error_code, created_at, updated_at, created_by) VALUES (?, 'cl', ?, ?, 1, 1, 1, ?, 'h', 'controller', 'rejected', 'stop_before_send', 1, 1, 'seed')", [`d-${task}`, `as-${task}`, `at-${task}`, `d-${task}`]);
};

describe("молчаливых карточек не остаётся", () => {
  it("снятый старой заморозкой пуск возвращается в очередь один раз", async () => {
    card("w1");
    withdrawn("w1");
    exec("UPDATE remote_dispatch SET last_error_code = 'frozen' WHERE dispatch_id = 'd-w1'");
    exec("UPDATE execution_attempt SET thread_id = NULL WHERE id = 'at-w1'");
    run((tx) => freezeNew(tx, { kind: "project", id: "p1" }, clock));
    marked("w1", "thread_failed", { text: "Пуск снят до отправки" });
    await pass();
    expect(attempts("w1")).toBe(1);
    run((tx) => unfreeze(tx, { kind: "project", id: "p1" }, "n1", clock));
    await pass();
    await pass();
    expect(attempts("w1")).toBe(2);
    expect(read("w1")).toMatchObject({ asked_round: null, wait_reason: null, round: 1, returns: 0 });
  });

  it.each([["попытку остановил владелец", (task: string) => attemptState(task, "stopped")], ["пуск снят до отправки", withdrawn]])(
    "%s — вопрос по карточке, без перепуска", async (_name, stop) => {
      card("w1");
      stop("w1");
      await pass();
      expect(read("w1")).toMatchObject({ asked_round: 1, wait_reason: "thread_failed" });
      expect(attempts("w1")).toBe(1);
      expect(state().state).toBe("running");
    });

  it("после остановки владельцем «Повторить» заводит новый пуск", async () => {
    card("w1");
    attemptState("w1", "stopped");
    const done = run((tx) => relaunchWork(tx, ports(), "w1"));
    expect([done, attempts("w1")]).toEqual([true, 2]);
  });

  it("запросы треда не читаются дольше пяти минут — вопрос; снова читаются — снят", async () => {
    card("w1");
    see("w1", "busy", { asking: undefined });
    await pass();
    clock += 4 * MINUTE;
    await pass();
    expect(read("w1").wait_reason).toBeNull();
    clock += 2 * MINUTE;
    await pass();
    expect(read("w1")).toMatchObject({ wait_reason: "permission_pending", wait_params: { text: "Запросы треда не читаются — проверьте тред" } });
    await pass();
    expect(read("w1").wait_reason).toBe("permission_pending");
    see("w1", "busy");
    await pass();
    expect(read("w1").wait_reason).toBeNull();
  });

  it("запросы не читаются, а тред упал — упавший разбирается", async () => {
    card("w1");
    see("w1", "failed", { asking: undefined });
    await pass();
    clock += MINUTE;
    await pass();
    expect(attempts("w1")).toBe(2);
  });

  it("для уже идущего треда срок начинается с первого наблюдения", async () => {
    card("w1");
    see("w1", "busy", { lastEventAt: clock - 3_600_000 });
    await pass();
    expect(reminders()).toBe(0);
    expect(read("w1").wait_reason).toBeNull();
    for (let minute = 0; minute < 60; minute++) {
      clock += 60_000;
      await pass();
    }
    expect(reminders()).toBe(1);
    expect(read("w1").wait_reason).toBeNull();
  });
});

describe("чужое и остановленное надзор не трогает", () => {
  it("вопрос проверяющей работы не снимается ходом автора", async () => {
    card("w1");
    card("v1", { kind: "verify", subject: "w1" });
    marked("w1", "silent", { task: "v1" });
    see("v1", "idle");
    see("w1", "busy");
    await pass();
    expect(read("w1")).toMatchObject({ wait_reason: "silent", wait_params: { task: "v1" } });
  });

  it("у остановленной заявки надзор молчит: тред, ждущий ответа, вопроса не заводит", async () => {
    card("w1");
    see("w1", "busy", { asking: true });
    runState("stopped");
    await pass();
    expect(attempts("w1")).toBe(1);
    expect(read("w1").wait_reason).toBeNull();
    expect(intents()).toEqual([]);
  });
});

/** Новая попытка пущена: у неё свой тред. */
const relaunched = (task: string, no: number) => {
  exec("UPDATE execution_attempt SET execution_state = 'running', thread_id = ?, provider_id = 'claude-code' WHERE task_id = ? AND attempt_no = ?", [`th-${task}-${no}`, task, no]);
  hosted[`th-${task}-${no}`] = { status: "busy", asking: false };
};
const failThread = (task: string, no: number, over: Partial<ThreadSeen> = {}) => void (hosted[no === 1 ? `th-${task}` : `th-${task}-${no}`] = { status: "failed", asking: false, ...over });

describe("сбой и лимит провайдера", () => {
  it("перепуск через 1, 5 и 15 минут, затем вопрос thread_failed", async () => {
    card("w1");
    for (const [no, minutes] of [[1, 1], [2, 5], [3, 15]] as const) {
      failThread("w1", no);
      await pass();
      clock += minutes * MINUTE - 1_000;
      await pass();
      expect(attempts("w1")).toBe(no);
      clock += 1_000;
      await pass();
      expect(attempts("w1")).toBe(no + 1);
      relaunched("w1", no + 1);
    }
    failThread("w1", 4);
    await pass();
    expect(read("w1")).toMatchObject({ wait_reason: "thread_failed" });
    expect(attempts("w1")).toBe(4);
  });

  it("сорвавшееся чтение карты отдаёт повтор очереди обновлений, не перепускает карточку", async () => {
    run(tx => saveIntroduction(tx, "c1", {
      commit: "1234567890123456789012345678901234567890", bindingId: "binding", refresh: true, map: true, review: false,
    }, clock, "pipeline"));
    card("w1");
    failThread("w1", 1);
    await pass();
    clock += 60_000;
    await pass();
    expect(attempts("w1")).toBe(1);
    expect(read("w1")).toMatchObject({ wait_reason: "thread_failed", wait_since: 1_060_000 });
  });

  it("тред ожил сам за время ожидания — перепуска нет, следующий сбой ждёт заново", async () => {
    card("w1");
    failThread("w1", 1);
    await pass();
    clock += 30_000;
    see("w1", "busy");
    await pass();
    clock += MINUTE;
    failThread("w1", 1);
    await pass();
    expect(attempts("w1")).toBe(1);
  });

  it.each(["budget-exceeded", "billing"])("лимит %s — сразу вопрос с причиной, без перепуска", async (failure) => {
    card("w1");
    failThread("w1", 1, { failure });
    await pass();
    expect(read("w1")).toMatchObject({ wait_reason: "thread_failed", wait_params: { limit: "claude-code", text: `Лимит провайдера claude-code: ${failure}` } });
    expect(attempts("w1")).toBe(1);
  });

  it("сброс разрешает все ожидающие карточки этой заявки и не держит другую", async () => {
    card("w1");
    card("w2");
    failThread("w1", 1, { failure: "rate-limit", retryAt: 1_120_000 });
    await pass();
    expect([...limitedProviders(st.port, clock, "другая заявка")]).toEqual([]);
    failThread("w2", 1, { failure: "rate-limit", retryAt: 1_120_000 });
    await pass();
    expect([read("w1").wait_reason, read("w2").wait_reason]).toEqual([null, null]);
    expect([attempts("w1"), attempts("w2")]).toEqual([2, 2]);
    uow = createUnitOfWork(st.port, () => null);
    expect([...limitedProviders(st.port, 1_239_999, "c1")]).toEqual(["claude-code"]);
    runState("paused");
    expect([...limitedProviders(st.port, 1_239_999, "c1")]).toEqual([]);
    runState("running");
    expect([...limitedProviders(st.port, 1_239_999, "c1")]).toEqual(["claude-code"]);
    expect([...limitedProviders(st.port, 1_240_000, "c1")]).toEqual([]);
  });

  it("истёкший сброс даёт паузу, второй отказ удваивает её, третий ставит один вопрос", async () => {
    card("w1");
    failThread("w1", 1, { failure: "rate-limit", retryAt: 999_999 });
    expect(await pass()).toBe(900_000);
    expect([...limitedProviders(st.port, 1_899_999, "c1")]).toEqual(["claude-code"]);
    clock = 1_900_000;
    relaunched("w1", 2);
    failThread("w1", 2, { failure: "rate-limit" });
    expect(await pass()).toBe(1_800_000);
    clock = 3_700_000;
    relaunched("w1", 3);
    failThread("w1", 3, { failure: "rate-limit" });
    card("w2");
    failThread("w2", 1, { failure: "rate-limit" });
    await pass();
    expect([read("w1").wait_reason, read("w2").wait_reason]).toEqual(["thread_failed", null]);
    expect([...limitedProviders(st.port, 8_000_000, "c1")]).toEqual(["claude-code"]);
    repeatCard("w1");
    expect([...limitedProviders(st.port, clock, "c1")]).toEqual([]);
  });

  it("сдача другой работы провайдера сбрасывает удвоение для следующего отказа", async () => {
    card("w1");
    card("w2");
    failThread("w1", 1, { failure: "rate-limit" });
    await pass();
    clock = 1_900_000;
    phase("w2", "review");
    run((tx) => recordProviderSubmission(tx, "w2", clock));
    await pass();
    relaunched("w1", 2);
    failThread("w1", 2, { failure: "rate-limit" });
    expect(await pass()).toBe(900_000);
  });

  it.each(["budget-exceeded", "billing"])("при %s заменяет прежний вопрос о разрешении", async (failure) => {
    card("w1");
    marked("w1", "permission_pending");
    failThread("w1", 1, { failure });
    await pass();
    expect(read("w1")).toMatchObject({ wait_reason: "thread_failed", wait_params: { limit: "claude-code" } });
  });

  it("ревью 2 — сдача работы в соседней заявке не сбрасывает серию", async () => {
    card("w1");
    exec("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c2', 'p1', 'Соседняя', 'active', 1, 1, 'seed')");
    run((tx) => {
      createRun(tx, { campaign_id: "c2", pipeline_id: "pl", branch: "imperium/c2" }, by());
      startRun(tx, "c2", by());
    });
    card("w2", { campaign: "c2", phase: "review" });
    failThread("w1", 1, { failure: "rate-limit" });
    await pass();
    clock = 1_900_000;
    run((tx) => recordProviderSubmission(tx, "w2", clock));
    expect(temporaryLimit(st.port, "c1", "claude-code")?.failures).toBe(1);
    relaunched("w1", 2);
    failThread("w1", 2, { failure: "rate-limit" });
    expect(await pass()).toBe(1_800_000);
  });

  it("ревью 3 — повтор остановленной карточки сохраняет чужой срок", async () => {
    card("w1");
    card("w2", { state: "stopped" });
    failThread("w1", 1, { failure: "rate-limit", retryAt: 11_800_000 });
    await pass();
    repeatCard("w2");
    expect(temporaryLimit(st.port, "c1", "claude-code")?.until).toBe(11_800_000);
  });

  it("ревью 3 — ответ на billing сохраняет чужой общий вопрос и запрет", async () => {
    card("w1");
    card("w2");
    for (const [at, no] of [[1_000_000, 1], [1_900_000, 2], [3_700_000, 3]] as const) {
      clock = at;
      if (no > 1) relaunched("w1", no);
      failThread("w1", no, { failure: "rate-limit" });
      await pass();
    }
    failThread("w2", 1, { failure: "billing" });
    await pass();
    repeatCard("w2");
    expect(read("w1").wait_params).toMatchObject({ rate_limit: "claude-code" });
    expect([...limitedProviders(st.port, 17_200_001, "c1")]).toEqual(["claude-code"]);
  });

  it("ревью 1 — ответ на billing после сдачи сохраняет попытку сданной работы", async () => {
    card("w1");
    failThread("w1", 1, { failure: "rate-limit" });
    await pass();
    clock = 1_900_000;
    relaunched("w1", 2);
    phase("w1", "review");
    run((tx) => recordProviderSubmission(tx, "w1", clock));
    failThread("w1", 2, { failure: "billing" });
    await pass();
    expect(read("w1").wait_reason).toBe("thread_failed");
    repeatCard("w1");
    await pass();
    expect(attempts("w1")).toBe(2);
    expect(st.port.get("SELECT phase FROM task WHERE id = 'w1'")).toEqual({ phase: "review" });
    expect(read("w1").wait_reason).toBeNull();
  });

  it("ревью 4 — ожидание общего ответа не переносит запрос разрешения в новую попытку", async () => {
    card("w1");
    card("w2");
    for (const [at, no] of [[1_000_000, 1], [1_900_000, 2], [3_700_000, 3]] as const) {
      clock = at;
      if (no > 1) relaunched("w1", no);
      failThread("w1", no, { failure: "rate-limit" });
      await pass();
    }
    marked("w2", "permission_pending");
    failThread("w2", 1, { failure: "rate-limit" });
    await pass();
    expect(attempts("w2")).toBe(2);
    expect(read("w2").wait_reason).toBeNull();
    repeatCard("w1");
    expect([...limitedProviders(st.port, clock, "c1")]).toEqual([]);
  });

  it("ревью — срок второго сброса больше максимальной паузы", async () => {
    card("w1");
    failThread("w1", 1, { failure: "rate-limit" });
    await pass();
    clock = 1_900_000;
    relaunched("w1", 2);
    failThread("w1", 2, { failure: "rate-limit", retryAt: 12_700_000 });
    expect(await pass()).toBe(10_800_000);
    expect(temporaryLimit(st.port, "c1", "claude-code")?.until).toBe(12_700_000);
  });

  it("перегрузка — не лимит: идут отсрочки", async () => {
    card("w1");
    failThread("w1", 1, { failure: "overloaded" });
    await pass();
    expect(read("w1").wait_reason).toBeNull();
  });

  it("провайдер закрывается, когда вопрос о лимите стоит у трёх карточек, и открывается после ответа", async () => {
    for (const task of ["w1", "w2", "w3"]) {
      card(task);
      failThread(task, 1, { failure: "budget-exceeded" });
    }
    await pass();
    expect([...limitedProviders(st.port, clock)]).toEqual(["claude-code"]);
    run((tx) => patchCard(tx, "w2", { asked_round: null, wait_reason: null, wait_params: null, wait_since: null }, by()));
    expect([...limitedProviders(st.port, clock)]).toEqual([]);
  });

  const threeLimits = async () => {
    for (const task of ["w1", "w2", "w3"]) {
      card(task);
      failThread(task, 1, { failure: "budget-exceeded" });
    }
    await pass();
  };

  it("вопрос о лимите закрывает провайдера 15 минут, дальше пуски идут снова", async () => {
    await threeLimits();
    clock += 15 * MINUTE;
    expect([...limitedProviders(st.port, clock)]).toEqual(["claude-code"]);
    clock += 1;
    expect([...limitedProviders(st.port, clock)]).toEqual([]);
  });

  it.each([["paused", []], ["stopped", []], ["waiting_owner", ["claude-code"]]] as const)("вопросы заявки %s в счёт: %j", async (to, halted) => {
    await threeLimits();
    run((tx) => void setRunState(tx, "c1", to, by()));
    expect([...limitedProviders(st.port, clock)]).toEqual(halted);
  });

  it("«Повторить» начинает счёт перепусков заново", async () => {
    card("w1");
    failThread("w1", 1);
    await pass();
    clock += MINUTE;
    await pass();
    relaunched("w1", 2);
    expect(run((tx) => relaunchWork(tx, ports(), "w1"))).toBe(true);
    relaunched("w1", 3);
    failThread("w1", 3);
    await pass();
    clock += MINUTE;
    await pass();
    expect(attempts("w1")).toBe(4);
  });
});

describe("паузы проверяющего", () => {
  it("кончила ход без отчёта и вердикта: напоминание сразу, замена — через десять минут после него", async () => {
    card("w1", { phase: "review" });
    card("v1", { kind: "verify", subject: "w1" });
    see("v1", "idle");
    await pass();
    expect(reminders()).toBe(1);
    clock += 9 * MINUTE;
    await pass();
    expect(attempts("v1")).toBe(1);
    clock += MINUTE;
    await pass();
    expect(attempts("v1")).toBe(2);
  });
});

/** Проверяющая отчиталась и перевела свою работу в `review`, а вердикта не вынесла: ход кончен, ждать нечего. */
describe("проверяющая сдала работу без вердикта", () => {
  const phaseOf = (task: string) => st.port.get<{ phase: string }>("SELECT phase FROM task WHERE id = ?", [task])!.phase;
  const texts = () => st.port.all<{ payload: string }>("SELECT payload_json AS payload FROM outbox WHERE kind = 'thread.send' ORDER BY rowid").map((row) => JSON.parse(row.payload).text);
  function handedIn(): void {
    card("w1", { phase: "review" });
    card("v1", { kind: "verify", subject: "w1", phase: "review" });
    exec("UPDATE task SET rev = 7 WHERE id = 'w1'");
    see("v1", "idle");
  }

  it("напоминание сразу — с инструментом, задачей и ревизией; замена через две минуты после него, задача снова в work", async () => {
    handedIn();
    await pass();
    expect(texts()).toEqual(["Империум: работа лежит в твоей копии, ждать ничего не нужно, вынеси вердикт инструментом imperium_review_verify по задаче w1, ревизия 7."]);
    clock += 2 * MINUTE - 1;
    await pass();
    expect([attempts("v1"), phaseOf("v1")]).toEqual([1, "review"]);
    clock += 1;
    await pass();
    expect([attempts("v1"), phaseOf("v1"), phaseOf("w1")]).toEqual([2, "work", "review"]);
  });

  it("проверяющая упала после сдачи — замене задача тоже возвращается в work", async () => {
    handedIn();
    see("v1", "failed");
    await pass();
    clock += MINUTE;
    await pass();
    expect([attempts("v1"), phaseOf("v1")]).toEqual([2, "work"]);
  });

  it("автора и проверяющую с вердиктом это не касается", async () => {
    card("w1", { phase: "review" });
    card("v1", { kind: "verify", subject: "w1", phase: "review" });
    verdict("v1");
    exec("UPDATE execution_attempt SET execution_state = 'queued' WHERE task_id = 'v1'");
    await pass();
    expect([phaseOf("v1"), phaseOf("w1"), reminders()]).toEqual(["review", "review", 0]);
  });

  it.each(["step_refused", null] as const)("застрявшее до обновления (замена ждёт пуска, задача в review, пометка %s) оживает само", async (mark) => {
    card("w1", { phase: "review" });
    card("v1", { kind: "verify", subject: "w1", phase: "review" });
    exec("UPDATE execution_attempt SET execution_state = 'queued', thread_id = NULL WHERE task_id = 'v1'");
    if (mark !== null) marked("w1", mark, { code: "task_not_ready", task: "v1" });
    await pass();
    expect(phaseOf("v1")).toBe("work");
    expect(read("w1")).toMatchObject({ asked_round: null, wait_reason: null });
    expect(state()).toMatchObject({ state: "running", wait_reason: null });
  });

  it("вопрос по другой работе той же карточки такое оживление не снимает", async () => {
    card("w1", { phase: "review" });
    card("v1", { kind: "verify", subject: "w1", phase: "review" });
    exec("UPDATE execution_attempt SET execution_state = 'queued', thread_id = NULL WHERE task_id = 'v1'");
    marked("w1", "step_refused", { code: "git_failed" });
    await pass();
    expect([phaseOf("v1"), read("w1").wait_reason]).toEqual(["work", "step_refused"]);
  });
});

const gone = (task: string, why = "Тред удалён") => void (hosted[`th-${task}`] = { status: "gone", gone: why, asking: false });

describe("пропавший тред", () => {
  it("перезапуск BB не расходует перепуск на случай исчезновения треда", async () => {
    card("w1");
    failThread("w1", 1, { restarted: true });
    expect(await pass()).toBe(5_000);
    clock += 5_000;
    await pass();
    expect(attempts("w1")).toBe(2);
    relaunched("w1", 2);
    hosted["th-w1-2"] = { status: "gone", gone: "Тред в архиве", asking: false };
    expect(await pass()).toBe(60_000);
    expect(read("w1").wait_reason).toBeNull();
    clock += 60_000;
    await pass();
    expect(attempts("w1")).toBe(3);
  });

  it("окружение живого треда запоминается и переживает пропажу треда — по нему берут его рабочую копию", async () => {
    card("w1");
    see("w1", "busy", { environmentId: "env-9" });
    await pass();
    gone("w1");
    await pass();
    expect(rememberedEnvironment(st.port, "th-w1")).toBe("env-9");
    expect(rememberedEnvironment(st.port, "th-w2")).toBeUndefined();
  });

  it.each(["Тред удалён", "Тред в архиве"])("%s у несданной работы — один перепуск через минуту, затем вопрос с причиной", async (why) => {
    card("w1");
    gone("w1", why);
    await pass();
    expect(attempts("w1")).toBe(1);
    clock += MINUTE;
    await pass();
    expect(attempts("w1")).toBe(2);
    relaunched("w1", 2);
    hosted["th-w1-2"] = { status: "gone", gone: why, asking: false };
    await pass();
    expect(read("w1")).toMatchObject({ wait_reason: "thread_failed", wait_params: { text: why } });
    expect(attempts("w1")).toBe(2);
  });

  it.each([["lost", "Попытка потеряна: тред пропал"], ["unknown", "Исход пуска неизвестен: тред не найден"]])(
    "попытка %s — то же, без чтения треда", async (attempt, why) => {
      card("w1");
      attemptState("w1", attempt);
      await pass();
      clock += MINUTE;
      await pass();
      expect(attempts("w1")).toBe(2);
      relaunched("w1", 2);
      exec("UPDATE execution_attempt SET execution_state = ? WHERE task_id = 'w1' AND attempt_no = 2", [attempt]);
      await pass();
      expect(read("w1")).toMatchObject({ wait_reason: "thread_failed", wait_params: { text: why } });
    });

  it.each(["permission_pending", "silent"] as const)("ждали ответа (%s), а тред пропал — прежний вопрос снят, дальше перепуск", async (reason) => {
    card("w1");
    marked("w1", reason);
    gone("w1");
    await pass();
    expect(read("w1").wait_reason).toBeNull();
    await pass();
    clock += MINUTE;
    await pass();
    expect(attempts("w1")).toBe(2);
  });

  it("работа сдана — пропажа треда ничего не заводит", async () => {
    card("w1", { phase: "review" });
    gone("w1");
    await pass();
    clock += HOUR;
    await pass();
    expect(read("w1").wait_reason).toBeNull();
    expect(attempts("w1")).toBe(1);
  });
});

/** host не ответил на создание треда: тред, может быть, жив, а привязать его пока нечему (ревью T1593). */
describe("исход пуска неизвестен, треда у попытки нет", () => {
  function unanswered(): void {
    card("w1");
    exec("UPDATE execution_attempt SET execution_state = 'unknown', thread_id = NULL WHERE id = 'at-w1'");
    exec("UPDATE task SET availability = 'unknown', block_reason = 'unknown_attempt_state' WHERE id = 'w1'");
    exec("INSERT INTO remote_dispatch (dispatch_id, cluster_id, assignment_id, attempt_id, epoch, fence_epoch, fence_attempt, correlation_id, payload_hash, side, state, created_at, updated_at, created_by) VALUES ('d-w1', 'cl', 'as-w1', 'at-w1', 1, 1, 1, 'corr', 'h', 'executor', 'unknown', 1, 1, 'seed')");
  }
  const kernelAsks = (id: string) => exec(
    "INSERT INTO question (id, campaign_id, addressee, text, options_json, blocks_json, status, created_at, updated_at, created_by) VALUES (?, 'c1', 'owner', 'сверка', '{}', '[\"w1\"]', 'open', 1, 1, 'seed')", [id]);
  const asked = () => st.port.all<{ status: string }>("SELECT status FROM question").map((row) => row.status);

  it("пока сверка ядра не кончилась — ни второго пуска, ни вопроса, сколько бы ни прошло", async () => {
    unanswered();
    await pass();
    clock += HOUR;
    await pass();
    expect([attempts("w1"), read("w1").wait_reason]).toEqual([1, null]);
  });

  it.each([
    ["question:dispatch.unknown_attempt_state:at-w1", "uncertain"], ["question:dispatch.forged_thread_blocks_retry:at-w1", "uncertain"],
    ["question:attempt.host_mismatch:at-w1", "uncertain"], ["question:dispatch.reconcile_stuck:d-w1", "unreadable"],
    ["question:binding_conflict:d-w1", "uncertain"], ["question:duplicate_thread_needs_owner:d-w1", "uncertain"],
  ])("сверка кончилась вопросом %s — вопрос по карточке, без перепуска", async (question, issue) => {
    unanswered();
    kernelAsks(question);
    await pass();
    expect(read("w1")).toMatchObject({ wait_reason: "thread_failed", wait_params: { launch_issue: issue } });
    expect(attempts("w1")).toBe(1);
  });

  it("«Повторить» пускает новый и снимает вопрос сверки; найденному позже прежнему треду — одна остановка", async () => {
    unanswered();
    kernelAsks("question:dispatch.unknown_attempt_state:at-w1");
    await pass();
    run((tx) => void expect(relaunchWork(tx, ports(), "w1")).toBe(true));
    expect([attempts("w1"), asked(), intents()]).toEqual([2, ["superseded"], []]);
    // Поздний ответ host привязал тред к уже закрытой попытке.
    exec("UPDATE execution_attempt SET thread_node_id = 'n1', thread_id = 'th-late' WHERE id = 'at-w1'");
    await pass();
    await pass();
    expect(intents()).toEqual([["thread.stop", "th-late"]]);
  });

  it("разрешённый повтор ждёт снятия паузы и открывает одну новую попытку", async () => {
    unanswered();
    const id = "question:dispatch.unknown_attempt_state:at-w1";
    kernelAsks(id);
    exec("UPDATE assignment SET side_effecting = 0, retry_on_absence = 1 WHERE id = 'as-w1'");
    exec("UPDATE question SET options_json = '{\"detail\":{\"dispatchId\":\"d-w1\",\"newAttempt\":true}}' WHERE id = ?", [id]);
    exec(`INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('dispatch_card_absence:d-w1','{"attemptRev":1,"checkedAt":1000000}',1,1,'seed')`);
    runState("paused");
    await pass();
    expect([attempts("w1"), read("w1").wait_reason]).toEqual([1, null]);
    runState("running");
    await pass();
    await pass();
    expect([attempts("w1"), read("w1").wait_reason, asked()]).toEqual([2, null, ["superseded"]]);
  });

  it("старый вопрос о ненайденном треде меняется на причину сбоя чтения", async () => {
    unanswered();
    marked("w1", "thread_failed", { text: "Исход пуска неизвестен: сверка тред не нашла" });
    kernelAsks("question:dispatch.reconcile_stuck:d-w1");
    await pass();
    expect(read("w1").wait_params).toEqual({ launch_issue: "unreadable" });
  });
});

// Ревью hot1: после отказа `verdict_required` проверяющая в `review` не попадает — долг виден по отчёту и концу хода.
describe("проверяющая без вердикта, оставшаяся в работе", () => {
  const texts = () => st.port.all<{ payload: string }>("SELECT payload_json AS payload FROM outbox WHERE kind = 'thread.send' ORDER BY rowid").map((row) => JSON.parse(row.payload).text as string);
  const FULL = "Империум: работа лежит в твоей копии, ждать ничего не нужно, вынеси вердикт инструментом imperium_review_verify по задаче w1, ревизия 7.";
  function idleReviewer(withReport: boolean): void {
    card("w1", { phase: "review" });
    card("v1", { kind: "verify", subject: "w1" });
    exec("UPDATE task SET rev = 7 WHERE id = 'w1'");
    // Отчёт нынешней попытки, как его пишет `result.report`.
    if (withReport) exec("INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, entity_refs_json, result, payload_json, created_at, updated_at, created_by) VALUES ('r-v1', 'n1', 900001, 1, 1, 'observed', 'result.report', '[]', 'ok', ?, 1, 1, 'seed')",
      [JSON.stringify({ task_id: "v1", attempt_id: "at-v1", result: "pass", summary: "Проверено" })]);
    see("v1", "idle");
  }

  it("отчиталась и кончила ход: полный текст сразу, замена — через две минуты", async () => {
    idleReviewer(true);
    await pass();
    expect(texts()).toEqual([FULL]);
    clock += 2 * MINUTE - 1;
    await pass();
    expect(attempts("v1")).toBe(1);
    clock += 1;
    await pass();
    expect(attempts("v1")).toBe(2);
  });

  it("кончила ход молча: полный текст сразу, но замену ждут десять минут", async () => {
    idleReviewer(false);
    await pass();
    expect(texts()).toEqual([FULL]);
    clock += 2 * MINUTE;
    await pass();
    expect(attempts("v1")).toBe(1);
  });

  it("ход идёт — не напоминают", async () => {
    idleReviewer(true);
    see("v1", "busy");
    await pass();
    expect(texts()).toEqual([]);
  });
});

// Ревью hot3, находки 2 и 3.
describe("снятая проверка и остановка её треда", () => {
  /** Проверяющая снята: задача отменена, попытка закрыта сбоем. */
  function withdrawnReview(task: string): void {
    card(task, { kind: "verify", subject: "w1" });
    phase(task, "cancelled");
    attemptState(task, "failed_infra");
  }
  const stopRow = (state: string, error: string | null = null) => {
    run((tx) => enqueue(tx, {
      id: "stop-at-v1", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th-v1" }, dedupeKey: "watch.stop:at-v1", targetNodeId: "n1",
      correlationId: "at-v1", createdAt: 1, createdBy: "pipeline", origin: { kind: "internal", step: "watch", nodeId: "n1" },
    }));
    exec("UPDATE outbox SET state = ?, last_error = ? WHERE id = 'stop-at-v1'", [state, error]);
  };

  it("тред, привязавшийся к отменённой проверке позже, останавливается — и только он", async () => {
    card("w1", { phase: "review" });
    withdrawnReview("v1");
    card("w2", { phase: "cancelled", state: "failed_infra" });
    await pass();
    await pass();
    expect(intents()).toEqual([["thread.stop", "th-v1"]]);
  });

  const refused = () => marked("w1", "step_refused", { code: "thread_stop_failed", task: "v1" });

  it("остановка подтвердилась — вопрос о ней снят, заявка идёт", async () => {
    card("w1", { phase: "review" });
    withdrawnReview("v1");
    stopRow("done");
    refused();
    await pass();
    expect(read("w1")).toMatchObject({ asked_round: null, wait_reason: null });
    expect(state()).toMatchObject({ state: "running", wait_reason: null });
  });

  it.each([["pending", null], ["failed", "retries_exhausted: x"]] as const)("остановка %s — вопрос стоит", async (row, error) => {
    card("w1", { phase: "review" });
    withdrawnReview("v1");
    stopRow(row, error);
    refused();
    await pass();
    expect(read("w1")).toMatchObject({ asked_round: 1, wait_reason: "step_refused" });
  });

  it("другой отказ шага остановка не снимает", async () => {
    card("w1", { phase: "review" });
    withdrawnReview("v1");
    stopRow("done");
    marked("w1", "step_refused", { code: "workspace_unavailable", task: "v1" });
    await pass();
    expect(read("w1")).toMatchObject({ asked_round: 1, wait_reason: "step_refused" });
  });
});

it("подтверждённая ошибка освобождает место проверяющего, занятый и непрочитанный тред держат его", async () => {
  card("w1", { phase: "review" });
  card("v1", { kind: "verify", subject: "w1" });
  const seats = () => occupiedPlaces(st.port, "", "review");
  await pass();
  expect(seats()).toBe(1);

  see("v1", "failed", { failure: "billing" });
  await pass();
  expect(seats()).toBe(0);
  expect(readCardFacts(st.port, "c1", new Set()).find(({ task_id }) => task_id === "v1")).toMatchObject({ seatObservation: "failed" });
  expect(read("w1").wait_reason).toBe("thread_failed");

  hosted["th-v1"] = undefined;
  await pass();
  expect(seats()).toBe(1);

  see("v1", "failed", { failure: "billing" });
  await pass();
  expect(seats()).toBe(0);
  see("v1", "busy");
  await pass();
  expect(seats()).toBe(1);
});

it("потерянная после сбоя попытка не возвращает занятость при новом проходе надзора", async () => {
  card("w1");
  see("w1", "failed", { failure: "billing" });
  await pass();
  expect(occupiedPlaces(st.port)).toBe(0);
  expect(read("w1").wait_reason).toBe("thread_failed");

  attemptState("w1", "lost");
  hosted["th-w1"] = undefined;
  await supervise(ports(), "c1");
  expect(occupiedPlaces(st.port)).toBe(0);
});
