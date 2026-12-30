// P7-14: `criteria.modify` и `check.run` через `execute` на настоящей базе. Проверки (2), (4), (5), (6), (12), (13), (14).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CANDIDATE, checksWorld, file } from "../../../../tests/support/checks-kit.ts";
import { agent } from "../../../../tests/support/ops-kit.ts";
import type { CommandActor } from "../envelope.ts";

let w: ReturnType<typeof checksWorld>;
beforeEach(() => {
  w = checksWorld();
});
afterEach(() => w.close());

const refused = (code: string, params?: Record<string, unknown>) =>
  ({ status: "rejected", error: { code, ...(params === undefined ? {} : { params }) } });
const UNSIGNED: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A0" };
const AUTOMATION: CommandActor = { kind: "automation", id: "scheduler", via: "scheduler", assurance: "internal" };
const events = (action: string) => w.k.rows<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = ? ORDER BY seq", [action]).map((r) => JSON.parse(r.payload_json) as Record<string, unknown>);

describe("criteria.modify", () => {
  it("(1), (2) владелец-автор задаёт критерий своей задаче: строка, ожидание, два события, ревизия +1", () => {
    w.run("UPDATE task SET rev = 3 WHERE id = 't1'");
    const done = w.add();
    expect(done).toMatchObject({ status: "ok", new_rev: 4 });
    const id = w.criteria()[0]!.id;
    expect(w.criteria()).toEqual([{ id, version: 1, text: "Файл отчёта создан", expect: { path: "REPORT.md", kind: "contains", value: "Готово" } }]);
    expect(events("criteria.modify")).toEqual([{ change: "add", criterion_id: id, version: 1 }]);
    expect(events("criterion.add")).toEqual([expect.objectContaining({ id, task_id: "t1", version: 1 })]);
    expect(w.k.rows("SELECT correlation_id FROM event WHERE action IN ('criteria.modify', 'criterion.add')")).toEqual([{ correlation_id: "corr" }, { correlation_id: "corr" }]);
    expect(w.k.rows("SELECT 1 FROM command_log")).toHaveLength(1);
  });

  it("(2) критерий чужой задачи владельцем — ok", () => {
    w.run("UPDATE task SET created_by = 'somebody' WHERE id = 't1'");
    expect(w.add().status).toBe("ok");
  });

  it("правка: версия +1, отсутствующее наследуется", () => {
    w.add();
    const id = w.criteria()[0]!.id;
    expect(w.send("criteria.modify", { change: "edit", criterion_id: id, text: "Другой текст" }).status).toBe("ok");
    expect(w.criteria()[0]).toEqual({ id, version: 2, text: "Другой текст", expect: { path: "REPORT.md", kind: "contains", value: "Готово" } });
    expect(w.send("criteria.modify", { change: "edit", criterion_id: id, check: { path: "B.md", expect: { kind: "exists" } } }).status).toBe("ok");
    expect(w.criteria()[0]).toEqual({ id, version: 3, text: "Другой текст", expect: { path: "B.md", kind: "exists", value: null } });
  });

  it.each(["../x", "/etc/passwd", "a\\b", "", "docs/", "a//b", "./a", "a/./b", "a/..", "a\0b"])("(5) путь %j — invalid_payload", (path) => {
    expect(w.add(path)).toMatchObject(refused("invalid_payload"));
    expect(w.snapshot()).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it.each([
    ["неизвестный вид ожидания", { expect: { kind: "regex", value: "x" } }],
    ["sha256 не 64 hex", { expect: { kind: "sha256", value: "AB".repeat(32) } }],
    ["contains пустой", { expect: { kind: "contains", value: "" } }],
    ["contains длиннее 200", { expect: { kind: "contains", value: "x".repeat(201) } }],
    ["exists со значением", { expect: { kind: "exists", value: "x" } }],
    ["пустой текст", { text: "  " }],
  ])("(5) %s — invalid_payload", (_name, over) => {
    expect(w.add("A.md", over)).toMatchObject(refused("invalid_payload"));
  });

  it("contains ровно 200 знаков принимается", () => {
    expect(w.add("A.md", { expect: { kind: "contains", value: "x".repeat(200) } }).status).toBe("ok");
  });

  it.each([
    ["add без check", { change: "add", text: "т" }],
    ["edit без полей", { change: "edit", criterion_id: "k1" }],
    ["лишнее поле", { change: "edit", criterion_id: "k1", text: "т", note: 1 }],
    ["неизвестная операция", { change: "remove", criterion_id: "k1" }],
  ])("(4) %s — invalid_payload", (_name, payload) => {
    expect(w.send("criteria.modify", payload)).toMatchObject(refused("invalid_payload"));
  });

  it("(4) без expected_rev — invalid_payload; чужая ревизия — conflict; задачи нет в области — отказ области", () => {
    expect(w.add("A.md", { expected_rev: null })).toMatchObject(refused("invalid_payload", { field: "expected_rev" }));
    expect(w.add("A.md", { expected_rev: 7 })).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
    expect(w.add("A.md", { scope: { task: "t9" }, expected_rev: 1 }).status).toBe("rejected");
    expect(w.snapshot()).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it.each(["queued", "finished", "failed_infra"])("(4) строка попытки в состоянии %s закрывает критерии — criteria_locked", (state) => {
    w.add();
    w.k.seedAttempt("t1", "at1", state);
    expect(w.add("B.md")).toMatchObject(refused("criteria_locked"));
    expect(w.send("criteria.modify", { change: "edit", criterion_id: w.criteria()[0]!.id, text: "х" })).toMatchObject(refused("criteria_locked"));
    expect(w.criteria()).toHaveLength(1);
  });

  it("(4) правка критерия не этой задачи — criterion_not_found", () => {
    expect(w.send("criteria.modify", { change: "edit", criterion_id: "нет", text: "х" })).toMatchObject(refused("criterion_not_found", { id: "нет" }));
  });

  it("(12) сбой записи ожидания откатывает строку критерия и событие", () => {
    w.close();
    w = checksWorld({ port: (port) => ({ ...port, run: (sql, params) => {
      if (sql.startsWith("INSERT INTO criterion_check")) throw new Error("disk");
      return port.run(sql, params);
    } }) });
    expect(w.add().status).not.toBe("ok");
    expect(w.snapshot()).toEqual([0, 0, 0, 0, 0, 0]);
    expect(w.rev()).toBe(1);
  });
});

describe("check.run", () => {
  const ready = () => {
    w.add();
    w.submit();
  };

  it("(1) сквозной литерал операции: ok, запуск 1, доказательство, событие, ревизия +1", () => {
    ready();
    w.run("UPDATE task SET rev = 9 WHERE id = 't1'");
    const done = w.check({}, { expected_rev: 9 });
    expect(done).toMatchObject({ status: "ok", new_rev: 10 });
    expect(events("check.run")).toEqual([{
      run_id: expect.any(String), run_no: 1, complete: true, candidate: CANDIDATE,
      criteria: [{
        criterion_id: w.criteria()[0]!.id, version: 1, path: "REPORT.md", result: "pass", reason: null, size_bytes: 24,
        sha256: "035cb64778ed3b3a94308b80b8cb8c7fd1ebe56c32dd82059b66f22d91961263", evidence_id: expect.any(String),
      }],
    }]);
    expect(w.k.row("SELECT level, result, source_commit, log_ref, contract_rev_id, requirement_ids_json AS rq, effective_config_hash AS hash FROM evidence")).toEqual({
      level: "verified_by_run", result: "pass", source_commit: CANDIDATE,
      log_ref: `command:${w.k.row("SELECT command_id FROM command_log WHERE name = 'check.run'")!.command_id}`,
      contract_rev_id: "cr1", rq: '["rq1"]', hash: "hash-at1",
    });
    expect([w.count("check_run"), w.count("check_result"), w.count("evidence")]).toEqual([1, 1, 1]);
  });

  it("(1) результат fail — статус команды всё равно ok", () => {
    ready();
    expect(w.check({ "REPORT.md": file("REPORT.md", { content: "Черновик", sha256: "b".repeat(64) }) }).status).toBe("ok");
    expect(events("check.run")[0]).toMatchObject({ complete: true, criteria: [{ result: "fail", reason: "text_missing" }] });
  });

  it("(9) неполный запуск: ok, кандидата и доказательств нет, событие несёт оба итога", () => {
    w.add("A.md");
    w.add("B.md");
    w.submit();
    expect(w.check({ "B.md": { kind: "failed" } }).status).toBe("ok");
    expect(events("check.run")[0]).toMatchObject({
      complete: false, candidate: null,
      criteria: [{ path: "A.md", result: "pass", evidence_id: null }, { path: "B.md", result: "inconclusive", reason: "read_failed", sha256: null, size_bytes: null, evidence_id: null }],
    });
    expect(w.count("evidence")).toBe(0);
  });

  it("(4) тело не пустое, нет expected_rev — invalid_payload", () => {
    ready();
    expect(w.send("check.run", { force: true })).toMatchObject(refused("invalid_payload"));
    expect(w.send("check.run", {}, { expected_rev: null })).toMatchObject(refused("invalid_payload", { field: "expected_rev" }));
  });

  it("(4) строка 6 по порядку: фаза, критерии, попытка, требование", () => {
    expect(w.check()).toMatchObject(refused("task_not_in_review"));
    w.run("UPDATE task SET phase = 'review' WHERE id = 't1'");
    expect(w.check({}, { cell: null })).toMatchObject(refused("criteria_missing"));
    w.run("UPDATE task SET phase = 'ready' WHERE id = 't1'");
    w.add();
    w.run("UPDATE task SET phase = 'review' WHERE id = 't1'");
    expect(w.check({}, { cell: null })).toMatchObject(refused("attempt_missing"));
    w.submit();
    w.run("UPDATE execution_attempt SET thread_id = NULL WHERE id = 'at1'");
    expect(w.check({}, { cell: null })).toMatchObject(refused("attempt_missing"));
    w.run("UPDATE execution_attempt SET thread_id = 'th1' WHERE id = 'at1'");
    w.run("UPDATE requirement SET status = 'withdrawn'");
    expect(w.check({}, { cell: null })).toMatchObject(refused("requirement_missing"));
    expect(w.count("check_run")).toBe(0);
  });

  it("(4) обязательный критерий без ожидания — criteria_missing", () => {
    ready();
    w.run("INSERT INTO criterion (id, task_id, text, version, mandatory, created_at, updated_at, created_by) VALUES ('old', 't1', 'прежний', 1, 1, 9, 1, 'seed')");
    expect(w.check({}, { cell: null })).toMatchObject(refused("criteria_missing"));
  });

  const stale = [
    ["ячейки нет", null],
    ["другая команда", { commandId: "01930000-0000-7000-800d-999999999999" }],
    ["другая попытка", { attemptId: "at0" }],
    ["другой тред", { threadId: "th9" }],
    ["другой host попытки", { attemptHostId: "h2" }],
    ["другой номер последнего запуска", { lastRunNo: 1 }],
    ["критерии не те", { criteria: [] }],
    ["чтение с другого host", { environment: { environmentId: "env1", hostId: "h1", path: "/w/t1" }, criteria: "host" }],
    ["чтение из другого корня", { criteria: "root" }],
  ] as const;
  it.each(stale)("(6), (23) %s → check_not_prepared: временный отказ, строк +0, в журнале команд нет", (_name, cell) => {
    ready();
    const before = [w.snapshot(), w.count("command_log"), w.rev()];
    let over = cell as Record<string, unknown> | null;
    if (cell !== null && typeof (cell as { criteria?: unknown }).criteria === "string") {
      const seen = w.observe("x").criteria.map((c) => ({
        ...c, read: { ...c.read!, ...((cell as { criteria: string }).criteria === "host" ? { hostId: "h2" } : { rootPath: "/w/other" }) },
      }));
      over = { criteria: seen };
    }
    const done = w.check({}, { cell: over });
    expect(done).toMatchObject({ status: "rejected", error: { code: "check_not_prepared", retryable: true } });
    expect([w.snapshot(), w.count("command_log"), w.rev()]).toEqual(before);
    expect(w.check().status).toBe("ok");
  });

  it("(6) критерий другой версии → check_not_prepared", () => {
    ready();
    const seen = w.observe("x").criteria.map((c) => ({ ...c, version: 2 }));
    expect(w.check({}, { cell: { criteria: seen } })).toMatchObject(refused("check_not_prepared"));
  });

  it("(6) между подготовкой и командой прошёл другой запуск → rev_conflict", () => {
    ready();
    const rev = w.rev();
    w.check();
    expect(w.check({}, { expected_rev: rev })).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
    expect(w.count("check_run")).toBe(1);
  });

  it("повтор принятой команды отдаёт сохранённый ответ, запусков +0; иное тело — command_id_reused", () => {
    ready();
    const command_id = w.nextId();
    const first = w.check({}, { command_id, expected_rev: w.rev() });
    const rev = w.rev() - 1;
    expect(w.send("check.run", {}, { command_id, expected_rev: rev })).toEqual(first);
    expect(w.send("check.run", { x: 1 }, { command_id, expected_rev: rev })).toMatchObject(refused("command_id_reused"));
    expect(w.count("check_run")).toBe(1);
  });

  it("(12) отказ записи итога откатывает команду целиком", () => {
    w.close();
    let armed = false;
    w = checksWorld({ port: (port) => ({ ...port, run: (sql, params) => {
      if (armed && sql.includes("INSERT INTO check_result")) throw new Error("disk");
      return port.run(sql, params);
    } }) });
    ready();
    const before = [w.snapshot(), w.rev()];
    armed = true;
    expect(w.check().status).not.toBe("ok");
    expect([w.snapshot(), w.rev()]).toEqual(before);
  });

  it("(14) содержимое файла не попадает в события, журнал команд и строки проверки", () => {
    const marker = ["строка", "только", "в", "файле"].join("-");
    ready();
    const answers = { "REPORT.md": file("REPORT.md", { content: `Готово ${marker}` }) };
    const done = w.check(answers);
    const dump = JSON.stringify([done, ...["event", "command_log", "evidence", "check_run", "check_result"].map((t) => w.k.rows(`SELECT * FROM ${t}`))]);
    expect([done.status, dump.includes(marker)]).toEqual(["ok", false]);
  });
});

describe("(13) допуск по каналам", () => {
  const ready = () => {
    w.add();
    w.submit();
  };

  it("панель без подписи: criteria.modify — approval_required, check.run — assurance_too_low", () => {
    expect(w.add("A.md", { actor: UNSIGNED })).toMatchObject(refused("permission_denied", { reason: "approval_required" }));
    ready();
    expect(w.check({}, { actor: UNSIGNED })).toMatchObject(refused("permission_denied", { reason: "assurance_too_low" }));
    expect(w.count("check_run")).toBe(0);
  });

  it.each([["criteria.modify", "permission_denied"], ["check.run", "check_not_prepared"]] as const)("%s: агент — unknown_action_for_subject, CLI — отказ права, автоматизация — %s", (name, automation) => {
    ready();
    const payload = name === "check.run" ? {} : { change: "add", text: "т", check: { path: "A.md", expect: { kind: "exists" } } };
    const before = w.snapshot();
    expect(w.send(name, payload, { actor: agent("exec") })).toMatchObject(refused("permission_denied", { reason: "unknown_action_for_subject" }));
    // К4: `check.run` выдаётся и автоматизации — без наблюдения команда всё равно не проходит.
    expect(w.send(name, payload, { actor: AUTOMATION })).toMatchObject(refused(automation));
    expect(w.send(name, payload, { actor: { kind: "user", id: "cli-user", via: "cli", assurance: "A0" } })).toMatchObject(refused("permission_denied"));
    expect(w.snapshot()).toEqual(before);
  });
});

describe("очистка свободного текста (P7-08b)", () => {
  /** Известные значения секретов; список растёт по ходу теста. */
  let known: string[];
  const hit = (value: unknown) => known.some((secret) => JSON.stringify(value ?? null).includes(secret));
  const wiped = <T>(value: T): T =>
    value === undefined ? value : (JSON.parse(known.reduce((json, secret) => json.replaceAll(secret, "ref"), JSON.stringify(value))) as T);
  beforeEach(() => {
    known = [];
    w.close();
    w = checksWorld({ sanitizer: { text: wiped, record: wiped, dirty: hit, holds: hit } });
  });

  it.each([
    ["в пути", "TOPSECRET.md", { kind: "exists" }],
    ["в значении ожидания", "A.md", { kind: "contains", value: "TOPSECRET" }],
  ])("секрет %s — sensitive_payload, критерий не записан", (_name, path, expectation) => {
    known = ["TOPSECRET"];
    expect(w.add(path, { expect: expectation })).toMatchObject(refused("invalid_argument", { reason: "sensitive_payload" }));
    expect([w.count("criterion"), w.count("criterion_check")]).toEqual([0, 0]);
  });

  it("секрет в тексте критерия, ставший известным позже, в итог запуска не переносится", () => {
    w.add();
    w.submit();
    known = ["Файл отчёта"];
    expect(w.check().status).toBe("ok");
    expect(w.k.rows("SELECT criterion_text FROM check_result")).toEqual([{ criterion_text: "ref создан" }]);
  });

  it("секрет в пути, ставший известным позже, в доказательство не переносится: запуск отклонён целиком", () => {
    w.add();
    w.submit();
    known = ["REPORT"];
    expect(w.check()).toMatchObject(refused("invalid_argument", { reason: "sensitive_payload" }));
    expect([w.count("check_run"), w.count("check_result"), w.count("evidence")]).toEqual([0, 0, 0]);
  });
});
