// К6 (T1575): порты и такты исполнителя конвейера. Приложение, граница субъекта и BB — двойники: здесь проверяется, что
// уходит в них и когда идёт проход.
import { describe, expect, it, vi } from "vitest";
import { createTestStorage } from "../../../tests/support/sqlite-port.ts";
import type { Issue } from "../../core/application/transports/actor-resolution.ts";
import { runMigrations } from "../../core/storage/migrate.ts";
import { activeCheckStart, recordCheckStart, wholeCheckStarts } from "../../core/orchestration/pipeline/check-attempts.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { enqueue } from "../../core/storage/outbox.ts";
import { createUnitOfWork } from "../../core/storage/unit-of-work.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { retryWaker } from "./pipeline-retries.ts";
import { pipelineHealth } from "./pipeline-monitor.ts";
import { pipelineCommand, pipelineTicks, projectMachine, serialTick } from "./pipeline-ticks.ts";

const EVIDENCE = { channel: "automation", policy: "pipeline" };
const issue = () => ({ ok: true, evidence: EVIDENCE }) as unknown as Issue;

it("наступивший срок повтора остановки главного сам будит выдачу один раз", () => {
  const st = createTestStorage();
  try {
    expect(runMigrations({ port: st.port, host: st.host, defs: MIGRATION_DEFS, holdBreaking: false, now: () => 0 }).ok).toBe(true);
    const uow = createUnitOfWork(st.port, () => null);
    const saved = uow.run((tx) => {
      enqueue(tx, {
        id: "quiet", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "main", firstTurnOnly: true },
        dedupeKey: "main:quiet:main:1", createdAt: 1, createdBy: "pipeline",
      });
      tx.run("UPDATE outbox SET attempts = 1, next_at = 11000 WHERE id = 'quiet'");
    });
    expect(saved.ok).toBe(true);
    const wake = vi.fn();
    const recheck = vi.fn();
    let now = 10_999;
    const look = retryWaker((read) => uow.read(read), () => now, wake, recheck);
    look();
    expect(wake).not.toHaveBeenCalled();
    now = 11_000;
    look();
    look();
    expect(wake).toHaveBeenCalledTimes(1);
    expect(recheck).not.toHaveBeenCalled();
  } finally {
    st.close();
  }
});

describe("команда ядра от имени политики", () => {
  const command = { name: "task.create", scope: { campaign: "c1" }, payload: { title: "т" }, commandId: "01930000-0000-7000-8000-000000000001" };

  it("конверт без субъекта из тела; свидетельство — политики; ссылки результата отданы", async () => {
    const execute = vi.fn(async () => ({ status: "ok" as const, entity_refs: [{ type: "task", id: "t9", rev: 1 }], event_id: "e" }));
    const run = pipelineCommand({ issue, execute, routes: {}, now: () => 7 });
    expect(await run(command)).toEqual({ ok: true, refs: [{ type: "task", id: "t9", rev: 1 }] });
    expect(execute).toHaveBeenCalledWith(
      { command_id: command.commandId, name: "task.create", scope: { campaign: "c1" }, payload: { title: "т" }, issued_at: 7, correlation_id: command.commandId },
      EVIDENCE,
    );
  });

  it("ревизия названа — уходит; отказ — код; команда с чтениями хоста идёт своим маршрутом", async () => {
    const execute = vi.fn();
    const route = vi.fn(async () => ({ status: "rejected" as const, entity_refs: [], event_id: null, error: { code: "launch_limit_reached", i18n_key: "k", params: {}, retryable: false } }));
    const run = pipelineCommand({ issue, execute, routes: { "attempt.start": route }, now: () => 7 });
    expect(await run({ ...command, name: "attempt.start", expectedRev: 4 })).toEqual({ ok: false, code: "launch_limit_reached" });
    expect(route.mock.calls[0]).toMatchObject([{ name: "attempt.start", expected_rev: 4 }, EVIDENCE]);
    expect(execute).not.toHaveBeenCalled();
  });

  it("подготовка команды прохода читает наблюдаемый хост и получает сторож выгрузки", async () => {
    const bb = { sdk: {} } as TransportsContext["bb"];
    const stopped = () => false;
    const route = vi.fn(async () => ({ status: "ok" as const, entity_refs: [], event_id: null }));
    const wiring = { issue, execute: vi.fn(), routes: { "check.run": route }, now: () => 7, stopped, bb };
    const run = pipelineCommand(wiring);
    await run({ ...command, name: "check.run" });
    expect(route).toHaveBeenCalledWith(expect.objectContaining({ name: "check.run" }), EVIDENCE, stopped, bb);
  });

  it("причина отказа отдаётся исполнителю: по ней он решает, что доделать", async () => {
    const execute = vi.fn(async () => ({ status: "rejected" as const, entity_refs: [], event_id: null, error: { code: "acceptance_not_permitted", i18n_key: "k", params: { reason: "not_merged" }, retryable: false } }));
    const run = pipelineCommand({ issue, execute, routes: {}, now: () => 7 });
    expect(await run(command)).toEqual({ ok: false, code: "acceptance_not_permitted", reason: "not_merged" });
  });

  it.each([
    [{ state: "stop_requested" }, "previous_thread_stopping"],
    [{ reason: "previous_thread_alive", activity: "stopping" }, "previous_thread_stopping"],
    [{ reason: "previous_thread_alive", activity: "background" }, "previous_thread_background"],
  ] as const)("причина незакрытой попытки сохраняется при передаче шага", async (params, reason) => {
    const execute = async () => ({ status: "rejected" as const, entity_refs: [], event_id: null,
      error: { code: "attempt_still_open", i18n_key: "k", params, retryable: true } });
    const run = pipelineCommand({ issue, execute, routes: {}, now: () => 7 });
    expect(await run({ ...command, name: "attempt.start" })).toEqual({ ok: false, code: "attempt_still_open", reason, retryable: true });
  });

  it("политики нет у границы — команда не уходит", async () => {
    const execute = vi.fn();
    const run = pipelineCommand({ issue: () => ({ ok: false }) as unknown as Issue, execute, routes: {}, now: () => 7 });
    expect(await run(command)).toEqual({ ok: false, code: "permission_denied" });
    expect(execute).not.toHaveBeenCalled();
  });
});

describe("машина проекта", () => {
  const bb = (sources: unknown, head: unknown = "a".repeat(40)) => ({
    sdk: { projects: { get: async ({ projectId }: { projectId: string }) => ({ id: projectId, sources }) } },
    hosts: { experimental_client: () => ({ call: async (_method: string, input: { path: string }) => ({ ok: true, headCommit: head, path: input.path }) }) },
  });
  const local = { id: "s", type: "local_path", hostId: "h1", path: "/srv/web", isDefault: true };

  it("локальный источник по умолчанию и вершина его репозитория", async () => {
    const machine = projectMachine(bb([{ type: "other" }, { ...local, path: "/srv/old", isDefault: false }, local]) as never, () => "bbp1");
    expect(await machine("p1")).toEqual({ hostId: "h1", repository: "/srv/web", head: "a".repeat(40) });
  });

  it.each([
    ["нет привязки", () => undefined, [local]],
    ["нет локального источника", () => "bbp1", [{ type: "other" }]],
  ])("%s — машины нет", async (_name, binding, sources) => {
    expect(await projectMachine(bb(sources) as never, binding)("p1")).toBeUndefined();
  });

  it("репозиторий пуст либо host не ответил — машины нет", async () => {
    expect(await projectMachine(bb([local], null) as never, () => "bbp1")("p1")).toBeUndefined();
    const broken = { ...bb([local]), hosts: { experimental_client: () => ({ call: async () => Promise.reject(new Error("offline")) }) } };
    expect(await projectMachine(broken as never, () => "bbp1")("p1")).toBeUndefined();
  });

  it("отказ Git сохраняет ключ и файл для окна заявки", async () => {
    const denied = {
      ...bb([local]),
      hosts: { experimental_client: () => ({ call: async () => ({
        ok: false, reason: "repo_config_not_allowed", setting: "include.path", configFile: ".git/config",
      }) }) },
    };
    expect(await projectMachine(denied as never, () => "bbp1")("p1")).toEqual({
      refused: "repo_config_not_allowed", setting: "include.path", configFile: ".git/config",
    });
  });
});

describe("такт", () => {
  it("проходы не идут разом; повод во время прохода даёт ещё один; отказ не рвёт очередь", async () => {
    const seen: string[] = [];
    let release: () => void = () => undefined;
    const first = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    const tick = serialTick(async () => {
      calls += 1;
      seen.push(`start ${calls}`);
      if (calls === 1) await first;
      seen.push(`end ${calls}`);
      if (calls === 1) throw new Error("boom");
    }, () => seen.push("log"));
    const one = tick();
    const two = tick();
    const three = tick();
    release();
    await Promise.all([one, two, three]);
    expect(seen).toEqual(["start 1", "end 1", "log", "start 2", "end 2"]);
  });
});

describe("участок тактов", () => {
  it("независимый таймер сообщает о зависшем проходе, не запускает второй и снимает тревогу", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const st = createTestStorage();
    const disposers: (() => void)[] = [];
    try {
      expect(runMigrations({ port: st.port, host: st.host, defs: MIGRATION_DEFS, holdBreaking: false, now: () => 0 }).ok).toBe(true);
      st.port.run("INSERT INTO pipeline_run (campaign_id, pipeline_id, version, branch, state, created_at, updated_at, created_by) VALUES ('r', 'p', 1, 'imperium/r', 'running', 0, 0, 'test')");
      const publish = vi.fn();
      const hosts = vi.fn(async () => []);
      const context = {
        boundary: {}, application: { execute: vi.fn() }, clock: { now: Date.now }, nodeId: "n1", bootId: "b1",
        reconciled: () => true, stopping: () => false, effects: { held: () => false },
        storage: { uow: createUnitOfWork(st.port, () => null) },
        bb: {
          sdk: { hosts: { list: hosts } }, events: { on: () => undefined }, log: { warn: () => undefined },
          realtime: { publish }, onDispose: (hook: () => void) => void disposers.push(hook),
        },
      } as unknown as TransportsContext;
      let release!: () => void;
      const merge = vi.fn(() => new Promise<void>((done) => { release = done; }));
      let tick!: () => Promise<void>;
      const stopSchedule = vi.fn();
      const schedule = vi.fn((run: () => Promise<void>) => { tick = run; return stopSchedule; });
      const wire = pipelineTicks({}, () => issue, { call: () => ({}) }, () => undefined, merge,
        undefined, undefined, schedule);
      wire(context);
      wire(context);
      expect(disposers).toHaveLength(1);
      const running = tick();
      await vi.advanceTimersByTimeAsync(299_999);
      expect(pipelineHealth(context)).toMatchObject({ storage: "ok", bb: "ok", startedAt: 0, running: true, alert: null });
      expect(publish).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(publish).toHaveBeenCalledExactlyOnceWith("attempt-activity", {});
      expect(pipelineHealth(context)?.alert).toEqual({ cause: "pass_hung", since: 0, minutes: 5 });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(merge).toHaveBeenCalledTimes(1);
      expect(publish).toHaveBeenCalledTimes(1);
      st.port.run("UPDATE pipeline_run SET state = 'stopped' WHERE campaign_id = 'r'");
      release();
      await running;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(publish).toHaveBeenCalledTimes(2);
      expect(hosts).toHaveBeenCalled();

      st.port.run("UPDATE pipeline_run SET state = 'running' WHERE campaign_id = 'r'");
      merge.mockResolvedValue(undefined);
      await vi.advanceTimersByTimeAsync(360_000);
      expect(pipelineHealth(context)?.alert?.cause).toBe("pass_missing");
      expect(stopSchedule).toHaveBeenCalledTimes(1);
      expect(schedule).toHaveBeenCalledTimes(2);
      expect(merge).toHaveBeenCalledTimes(2);
      const key = wholeCheckStarts("r");
      context.storage.uow.run(tx => recordCheckStart(tx, key, "head", 0, "r"));
      expect(context.storage.uow.read(reader => activeCheckStart(reader, key))).toBe(true);
      await disposers[0]!();
      expect(context.storage.uow.read(reader => activeCheckStart(reader, key))).toBe(false);
    } finally {
      disposers.forEach((hook) => hook());
      st.close();
      vi.useRealTimers();
    }
  });

  const world = ({ events = true, reconciled = () => true }: { events?: boolean; reconciled?: () => boolean } = {}) => {
    const handlers: (() => void)[] = [];
    const disposers: (() => void)[] = [];
    const read = vi.fn(() => []);
    const on = (_name: string, handler: () => void) => {
      if (!events) throw new Error("нет такого события");
      handlers.push(handler);
    };
    const context = {
      boundary: {}, application: { execute: vi.fn() }, clock: { now: () => 1 }, nodeId: "n1", bootId: "b1", reconciled,
      storage: { uow: { read, run: () => ({ ok: true }) } },
      bb: { events: { on }, log: { warn: () => undefined }, realtime: { publish: () => undefined }, onDispose: (hook: () => void) => void disposers.push(hook) },
    } as unknown as TransportsContext;
    pipelineTicks({}, () => issue, { call: () => ({}) }, () => undefined)(context);
    // Чтения самого связывания (сигнал окну) проходом не считаются.
    read.mockClear();
    return { handlers, read, dispose: () => disposers.forEach((hook) => hook()) };
  };

  it("хост не принял события — связывание не падает, проход идёт по минуте", async () => {
    vi.useFakeTimers();
    const { read, dispose } = world({ events: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalled();
    dispose();
    vi.useRealTimers();
  });

  it("после сверки первый взгляд раз в секунду даёт проход, а не ждёт минуту", async () => {
    vi.useFakeTimers();
    let done = false;
    const { read, dispose } = world({ reconciled: () => done });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(read).not.toHaveBeenCalled();
    done = true;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(read).toHaveBeenCalled();
    dispose();
    vi.useRealTimers();
  });

  it("до сверки проход не идёт ни по событию, ни по минуте", async () => {
    vi.useFakeTimers();
    let done = false;
    const { handlers, read, dispose } = world({ reconciled: () => done });
    handlers[0]!();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).not.toHaveBeenCalled();
    done = true;
    handlers[0]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalled();
    dispose();
    vi.useRealTimers();
  });
});
