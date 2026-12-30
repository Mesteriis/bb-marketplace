import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestStorage } from "../../../tests/support/sqlite-port.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { runMigrations } from "../../core/storage/migrate.ts";
import { createOutboxRepository } from "../../core/storage/outbox.ts";
import { createUnitOfWork } from "../../core/storage/unit-of-work.ts";
import { holdFrozenSpawn } from "../../core/orchestration/stop/freeze.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { pipelineHealth, pipelinePass, startPipelineMonitor } from "./pipeline-monitor.ts";
import { pipelineHostProgress } from "./pipeline-host-progress.ts";

function fixture() {
  const db = createTestStorage();
  expect(runMigrations({ port: db.port, host: db.host, defs: MIGRATION_DEFS, holdBreaking: false, now: () => 0 }).ok).toBe(true);
  const committed = vi.fn();
  const uow = createUnitOfWork(db.port, () => null, undefined, committed);
  const writes = vi.spyOn(uow, "run");
  const hosts = vi.fn(async () => []);
  const publish = vi.fn();
  const held = vi.fn(() => false);
  const holds = vi.fn(({ id }: { id: string }) => id === "old");
  const context = {
    clock: { now: Date.now }, nodeId: "n1", bootId: "b1", reconciled: () => true,
    storage: { uow }, effects: { held, holds },
    bb: { sdk: { hosts: { list: hosts } }, realtime: { publish } },
  } as unknown as TransportsContext;
  let gap = 0;
  const elapsed = () => performance.now() + gap;
  const pass = pipelinePass(Date.now, elapsed);
  const kick = vi.fn();
  const stop = startPipelineMonitor(context, pass.read, kick, elapsed);
  const health = () => pipelineHealth(context);
  const sql = (statement: string) => db.port.run(statement);
  const close = () => { stop(); db.close(); };
  const run = () => sql("INSERT INTO pipeline_run (campaign_id, pipeline_id, version, branch, state, created_at, updated_at, created_by) VALUES ('r', 'p', 1, 'imperium/r', 'running', 0, 0, 'test')");
  return { close, sql, uow, writes, hosts, publish, pass, kick, health, run, stop, committed, held, sleep: (ms: number) => { gap += ms; } };
}

describe("независимое наблюдение за диспетчером", () => {
  let f: ReturnType<typeof fixture>;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
    vi.setSystemTime(0);
    f = fixture();
  });
  afterEach(() => {
    f.close();
    vi.useRealTimers();
  });

  it("долгий простой и ожидания владельца, места, лимита и снятия паузы обходятся без тревоги", async () => {
    await vi.advanceTimersByTimeAsync(600_000);
    expect(f.publish).not.toHaveBeenCalled();
    f.sql(`INSERT INTO pipeline_run (campaign_id, pipeline_id, version, branch, state, paused_at, created_at, updated_at, created_by) VALUES
      ('owner', 'p', 1, 'one', 'waiting_owner', 1, 0, 0, 'test'),
      ('seat', 'p', 1, 'two', 'running', 1, 0, 0, 'test'),
      ('pause', 'p', 1, 'three', 'paused', 1, 0, 0, 'test'),
      ('limit', 'p', 1, 'four', 'running', NULL, 0, 0, 'test')`);
    f.sql(`INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('watch:limit:limit:codex','{"until":1800000}',0,0,'test')`);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(f.health()?.work).toMatchObject({ runnable: 0, owner: 1, seat: 1, limit: 1, paused: 1 });
    expect(f.kick).not.toHaveBeenCalled();
    expect(f.publish).not.toHaveBeenCalled();
  });

  it("после скачка часов пропуск прохода отсчитывается заново; перезапуск возвращает состояние", async () => {
    f.run();
    await vi.advanceTimersByTimeAsync(270_000);
    f.sleep(730_000);
    vi.setSystemTime(1_000_000);
    await vi.advanceTimersByTimeAsync(329_999);
    expect(f.kick).not.toHaveBeenCalled();
    expect(f.health()?.alert).toBeNull();
    f.kick.mockImplementationOnce(() => { void f.pass.run(async () => undefined); });
    await vi.advanceTimersByTimeAsync(1);
    expect(f.kick).toHaveBeenCalledExactlyOnceWith("pass_missing");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.health()?.alert).toBeNull();
    expect(f.publish).toHaveBeenCalledTimes(2);
  });

  it("перевод настенных часов назад не откладывает восстановление потерянного таймера", async () => {
    f.run();
    await vi.advanceTimersByTimeAsync(270_000);
    vi.setSystemTime(-3_600_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.kick).toHaveBeenCalledExactlyOnceWith("pass_missing");
  });

  it.each([["work", "executors"], ["verify", "reviewers"]])("освобождённое место для %s возвращает потерянный такт", async (kind, pool) => {
    f.run();
    f.sql("UPDATE pipeline_run SET stage_key = 'one', paused_at = 1 WHERE campaign_id = 'r'");
    f.sql(`INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES
      ('pipeline:outside-seat-wait:r','1',0,0,'test'),
      ('pipeline:seat-queue:r','["ready"]',0,0,'test'),
      ('team.max_${pool}','1',0,0,'test')`);
    f.sql(`INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES
      ('ready','r','p','Готовая карточка','ready','runnable',0,0,'test'),
      ('busy','other','p','Место занято','work','runnable',0,0,'test')`);
    f.sql(`INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,round,created_at,updated_at,created_by) VALUES
      ('ready','r','one','${kind}',1,0,0,'test'),
      ('busy','other','one','${kind}',1,0,0,'test')`);
    f.sql(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,thread_id,created_at,updated_at,created_by)
      VALUES ('a','busy','as',1,'n1',1,1,'running','thread',0,0,'test')`);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(f.health()?.work).toMatchObject({ runnable: 0, seat: 1 });
    expect(f.kick).not.toHaveBeenCalled();
    f.sql(`INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES
      ('watch:limit:r:codex','{"provider":"codex","until":1800000}',0,0,'test')`);
    f.sql("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'a'");
    await vi.advanceTimersByTimeAsync(330_000);
    expect(f.health()?.work).toMatchObject({ runnable: 1, seat: 0, limit: 1 });
    expect(f.kick).toHaveBeenCalledExactlyOnceWith("pass_missing");
  });

  it("замороженный пуск не застрял: монитор и выдача видят одну доступную очередь", async () => {
    f.run();
    f.sql("UPDATE pipeline_run SET state = 'paused' WHERE campaign_id = 'r'");
    f.sql(`INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('r','pr','Заявка','active',0,0,'test')`);
    f.sql(`INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('freeze_new:project:pr','1',0,0,'test')`);
    f.sql(`INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by) VALUES
      ('spawn','thread.spawn','mutating','{"metadata":{"kind":"main","runId":"r"}}','main:spawn:r:spawn','pending',0,0,'test')`);
    const claim = createOutboxRepository(f.uow, holdFrozenSpawn).claim;
    expect(claim(0, 1)).toEqual({ ok: true, value: [] });
    await vi.advanceTimersByTimeAsync(600_000);
    expect(f.health()?.commandsSince).toBeNull();
    expect(f.publish).not.toHaveBeenCalled();
    expect(f.kick).not.toHaveBeenCalled();
    f.sql("DELETE FROM meta WHERE key = 'freeze_new:project:pr'");
    await vi.advanceTimersByTimeAsync(330_000);
    expect(f.health()?.commandsSince).toBe(630_000);
    expect(claim(930_000, 1)).toMatchObject({ ok: true, value: [{ id: "spawn", state: "inflight" }] });
  });

  it.each([["running", "'thread'"], ["queued", "NULL"]])("сверка слияния и попытка другого поставщика в состоянии %s остаются работой", async (state, thread) => {
    f.run();
    f.sql(`INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('watch:limit:r:codex','{"provider":"codex","until":1800000}',0,0,'test')`);
    f.sql(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,thread_id,provider_id,created_at,updated_at,created_by)
      VALUES ('a','t','as',1,'n1',1,1,'${state}',${thread},'claude-code',0,0,'test')`);
    f.sql(`INSERT INTO task (id,campaign_id,project_id,title,phase,availability,current_attempt_id,created_at,updated_at,created_by)
      VALUES ('t','r','p','Работа','work','runnable','a',0,0,'test')`);
    f.sql(`INSERT INTO pipeline_run (campaign_id, pipeline_id, version, branch, state, wait_reason, wait_params_json, wait_since, merging_head, created_at, updated_at, created_by)
      VALUES ('merge', 'p', 1, 'other', 'waiting_owner', 'result_ready', '{}', 0, 'head', 0, 0, 'test')`);
    void f.pass.run(() => new Promise<void>(() => {}));
    await vi.advanceTimersByTimeAsync(300_000);
    expect(f.health()?.work).toMatchObject({ runnable: 2, owner: 0, limit: 1 });
    expect(f.health()?.alert?.cause).toBe("pass_hung");
  });

  it("удержанная команда не скрывает следующую, доступную к выдаче", async () => {
    f.held.mockReturnValue(true);
    f.sql(`INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by) VALUES
      ('old','thread.spawn','mutating','{}','old','pending',0,0,'test'),
      ('new','thread.spawn','mutating','{}','new','pending',1,1,'test')`);
    const timer = setInterval(() => void f.pass.run(async () => undefined), 60_000);
    try {
      await vi.advanceTimersByTimeAsync(330_000);
      expect(f.health()?.alert?.cause).toBe("commands");
      f.sql("UPDATE outbox SET state = 'done' WHERE id = 'new'");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.health()?.alert).toBeNull();
    } finally { clearInterval(timer); }
  });

  it("штатные неудачные проходы не получают дополнительные пуски сторожа", async () => {
    f.run();
    const timer = setInterval(() => void f.pass.run(async () => { throw new Error("отказ"); }).catch(() => undefined), 60_000);
    try {
      await vi.advanceTimersByTimeAsync(600_000);
      expect(f.health()?.alert?.cause).toBe("pass_failed");
      expect(f.kick).not.toHaveBeenCalled();
    } finally { clearInterval(timer); }
  });

  it("долго не отвечающее чтение машины видно даже у заявки на приёмке", async () => {
    f.run();
    f.sql("UPDATE pipeline_run SET state = 'waiting_owner' WHERE campaign_id = 'r'");
    const bb = { sdk: { projects: { get: () => new Promise(() => {}) } } } as unknown as TransportsContext["bb"];
    const watched = pipelineHostProgress(bb, f.pass.observe);
    void f.pass.run(async () => { await watched.sdk.projects.get({ projectId: "project" }); });
    await vi.advanceTimersByTimeAsync(89_999);
    expect(f.health()?.alert).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.health()?.alert).toEqual({ cause: "pass_hung", since: 0, minutes: 1 });
    expect(f.kick).not.toHaveBeenCalled();
  });

  it("при нескольких внутренних отказах тревога относится к той же заявке и снимается успехом", async () => {
    f.run();
    for (let turn = 0; turn < 3; turn++) {
      await f.pass.run(async () => {
        f.pass.outcome("другая", true);
        f.pass.outcome("сверка:заявка", false);
      });
      await vi.advanceTimersByTimeAsync(30_000);
      if (turn < 2) expect(f.health()?.alert).toBeNull();
    }
    expect(f.health()?.alert?.cause).toBe("pass_failed");
    expect(f.kick).not.toHaveBeenCalled();
    await f.pass.run(async () => { f.pass.outcome("сверка:заявка", true); });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.health()?.alert).toBeNull();
  });

  it("без штатного таймера перепусков не больше трёх и пауза между ними растёт", async () => {
    f.run();
    const attempts: number[] = [];
    f.kick.mockImplementation(() => {
      attempts.push(Date.now());
      void f.pass.run(async () => { throw new Error("отказ"); }).catch(() => undefined);
    });
    await vi.advanceTimersByTimeAsync(1_200_000);
    expect(attempts).toEqual([330_000, 450_000, 690_000]);
    expect(f.health()?.alert?.cause).toBe("pass_failed");
  });

  it.each([[3, 110_000, 120_000], [16, 20_000, 30_000]])("последовательные чтения (%s) остаются движением", async (count, delay, budget) => {
    f.run();
    const bb = {
      hosts: { experimental_client: () => ({ call: () => new Promise((done) => setTimeout(done, delay)) }) },
    } as unknown as TransportsContext["bb"];
    const watched = pipelineHostProgress(bb, f.pass.observe);
    const client = watched.hosts.experimental_client({} as never);
    const running = f.pass.run(async () => {
      for (let index = 0; index < count; index++) await client.call("read", {}, { hostId: "h1", timeoutMs: budget });
    });
    await vi.advanceTimersByTimeAsync(300_000);
    expect(f.health()?.alert).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    await running;
    expect(f.publish).not.toHaveBeenCalled();
  });

  it("ответ BB сразу после сна не превращает разрыв часов в тревогу", async () => {
    f.run();
    let reply!: (hosts: never[]) => void;
    f.hosts.mockImplementationOnce(() => new Promise<never[]>((resolve) => { reply = resolve; }));
    await vi.advanceTimersByTimeAsync(60_000);
    f.sleep(540_000);
    vi.setSystemTime(600_000);
    reply([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.publish).not.toHaveBeenCalled();
    expect(f.kick).not.toHaveBeenCalled();
  });

  it("возобновляет завершившийся ошибкой проход после паузы и не тревожит об одном отказе", async () => {
    f.run();
    await expect(f.pass.run(async () => { throw new Error("отказ"); })).rejects.toThrow("отказ");
    f.kick.mockImplementationOnce(() => { void f.pass.run(async () => undefined); });
    await vi.advanceTimersByTimeAsync(149_999);
    expect(f.kick).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.kick).toHaveBeenCalledExactlyOnceWith("pass_failed");
    expect(f.health()?.alert).toBeNull();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.health()).toMatchObject({ alert: null, failed: false, finishedAt: 150_000 });
  });

  it("очереди предупреждают по одной, затем тревога исчезает при продвижении", async () => {
    f.sql(`INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by) VALUES
      ('stop','request_stop','mutating','{}','stop','pending',0,0,'test'),
      ('run','thread.spawn','mutating','{}','run','pending',0,0,'test')`);
    f.sql(`INSERT INTO inbox (id,source,source_key,payload_json,received_ts,created_at,updated_at,created_by)
      VALUES ('signal','bb','s','{}',0,0,0,'test')`);
    const timer = setInterval(() => void f.pass.run(async () => undefined), 60_000);
    try {
      await vi.advanceTimersByTimeAsync(330_000);
      expect(f.health()?.alert).toEqual({ cause: "commands", since: 30_000, minutes: 5 });
      f.sql("UPDATE outbox SET state = 'done' WHERE id = 'run'");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.health()?.alert).toEqual({ cause: "signals", since: 30_000, minutes: 6 });
      f.sql("UPDATE inbox SET processed_at = 390000 WHERE id = 'signal'");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(f.health()).toMatchObject({ alert: null, commandsSince: null, signalsSince: null });
      expect(f.kick).not.toHaveBeenCalled();
    } finally { clearInterval(timer); }
  });

  it("чередует пробы, а после выгрузки не читает BB и не пишет в базу", async () => {
    await vi.advanceTimersByTimeAsync(180_000);
    expect(f.writes).toHaveBeenCalledTimes(3);
    expect(f.hosts).toHaveBeenCalledTimes(3);
    expect(f.committed).not.toHaveBeenCalled();
    f.stop();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(f.writes).toHaveBeenCalledTimes(3);
    expect(f.hosts).toHaveBeenCalledTimes(3);
    expect(f.health()).toBeNull();
  });

  it("показывает повторный отказ базы и BB, убирает тревогу после ответа", async () => {
    f.run();
    f.writes.mockImplementationOnce(() => { throw new Error("запись не удалась"); });
    f.writes.mockImplementationOnce(() => { throw new Error("запись не удалась"); });
    f.hosts.mockRejectedValueOnce(new Error("нет связи")).mockRejectedValueOnce(new Error("нет связи"));
    await vi.advanceTimersByTimeAsync(89_999);
    expect(f.health()?.alert).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.health()?.alert?.cause).toBe("storage");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.health()?.alert?.cause).toBe("bb");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.health()).toMatchObject({ storage: "ok", bb: "ok", alert: null });
    expect(f.publish).toHaveBeenCalledTimes(3);
  });
});
