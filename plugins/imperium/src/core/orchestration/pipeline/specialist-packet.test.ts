import { renderCheckFixture } from "../../../../tests/support/check-digest.ts";
import { afterEach, expect, it } from "vitest";
import { createTestStorage } from "../../../../tests/support/sqlite-port.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { specialistPacket } from "./specialist-packet.ts";
import { readCard } from "./store.ts";

let st: ReturnType<typeof createTestStorage> | undefined;
afterEach(() => st?.close());

it("6293 №16: после первого отказа пакет собирает факты второго круга и две вершины", () => {
  st = createTestStorage();
  const { port, host } = st;
  expect(runMigrations({ holdBreaking: false, port, host, defs: MIGRATION_DEFS, now: () => 1 }).ok).toBe(true);
  const a = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const b = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const root = "cccccccccccccccccccccccccccccccccccccccc";
  port.run(`INSERT INTO pipeline_card (task_id, campaign_id, stage_key, kind, what, subject_task_id, round, returns, merge_json, head_commit, created_at, updated_at, created_by)
    VALUES ('16', '6293', 'build', 'conflict', 'Исправить подсчёт', 'original-16', 2, 1, ?, ?, 1, 1, 'test')`,
  ['{"round":2,"outcome":"conflict","files":["src/count.ts"]}', b]);
  port.run(`INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, result, entity_refs_json, payload_json, created_at, updated_at, created_by)
    VALUES ('685', 'n1', 685, 1, 1, 'observed', 'review.reject', 'ok', '[{"type":"task","id":"16","rev":2}]', '{"comment":"Нет пустого случая"}', 1, 1, 'test')`);
  for (const [step, id, sha] of [[0, "run-0", a], [4, "run-4", b]] as const) {
    port.run(`INSERT INTO pipeline_check (task_id, step, round, run_id, commit_sha, started_at, finished_at, outcome, created_at, updated_at, created_by)
      VALUES ('16', ?, 2, ?, ?, 1, 2, 'pass', 1, 1, 'test')`, [step, id, sha]);
    port.run(`INSERT INTO check_command_output (run_id, criterion_id, command, exit_code, timed_out, tail, duration_ms, created_at, updated_at, created_by)
      VALUES (?, 'test', 'npm test', 0, 0, 'Проверено', 1, 1, 1, 'test'), (?, 'build', 'npm run build', 0, 0, '', 1, 1, 1, 'test')`, [id, id]);
  }
  for (const [step, id] of [[2, "review"], [3, "tester"]] as const) {
    port.run(`INSERT INTO pipeline_card (task_id, campaign_id, stage_key, kind, subject_task_id, step, round, verdict, created_at, updated_at, created_by)
      VALUES (?, '6293', 'build', 'verify', '16', ?, 2, 'pass', 1, 1, 'test')`, [id, step]);
  }
  const packet = specialistPacket(port, readCard(port, "16")!, { reason: "merge_conflict" }, { runHead: root, base: a, diff: "+return 4" }, 1);
  expect(packet).toMatchObject({
    schema: 1, cause: "merge_conflict", head: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    runHead: "cccccccccccccccccccccccccccccccccccccccc", base: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  });
  const [basis, checks, diff] = packet!.facts.split("\n");
  expect(JSON.parse(basis!)).toMatchObject({ task: "16", what: "Исправить подсчёт", round: 2, returns: 1, limit: 1, conflict: ["src/count.ts"] });
  expect(JSON.parse(checks!)).toMatchObject({
    previousReturns: [{ seq: 1, comment: "Нет пустого случая" }],
    verdicts: [{ step: 2, verdict: "pass" }, { step: 3, verdict: "pass" }],
    commands: [
      { step: 0, sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", exit: 0 },
      { step: 0, sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", exit: 0 },
      { step: 4, sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", exit: 0 },
      { step: 4, sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", exit: 0 },
    ],
  });
  expect(checks).not.toContain("Проверено");
  expect(checks).not.toContain("Вывод не сохранён");
  expect(diff).toBe("+return 4");

  port.run(`INSERT INTO check_command_output (run_id, criterion_id, command, exit_code, timed_out, tail, duration_ms, created_at, updated_at, created_by)
    VALUES ('run-4', 'empty', 'npm run empty', 2, 0, 'Ошибка на пустом списке', 5, 1, 1, 'test')`);
  const failed = specialistPacket(port, readCard(port, "16")!, { reason: "commands", step: 4 }, { runHead: root, base: a, diff: "+return 4" }, 1);
  const observed = JSON.parse(failed!.facts.split("\n")[1]!).commands;
  expect(observed[0]).toMatchObject({ command: "npm run empty", exit: 2, tail: "Ошибка на пустом списке" });
  expect(observed[1]).toMatchObject({ command: "npm test", exit: 0 });
  expect(observed[1]).not.toHaveProperty("tail");
});

it("пакет специалиста укладывает сводку без разрыва JSON и сообщает число скрытых тестов", () => {
  st = createTestStorage();
  const { port, host } = st;
  expect(runMigrations({ holdBreaking: false, port, host, defs: MIGRATION_DEFS, now: () => 1 }).ok).toBe(true);
  port.run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,round,head_commit,created_at,updated_at,created_by)
    VALUES ('16','c1','build','work',1,'head',1,1,'seed')`);
  port.run(`INSERT INTO pipeline_check(task_id,step,round,run_id,commit_sha,started_at,finished_at,outcome,created_at,updated_at,created_by)
    VALUES ('16',1,1,'r1','head',1,2,'fail',1,1,'seed')`);
  const digest = { tool: "vitest", unit: "tests", passed: 0, failed: 300, skipped: 0, warnings: null, hidden: 299, lines: 600,
    failures: [{ name: "Пустой ответ", text: "Ожидался объект, получен null" }], more: [] };
  port.run(`INSERT INTO check_command_output(run_id,criterion_id,command,exit_code,timed_out,tail,duration_ms,digest_json,created_at,updated_at,created_by)
    VALUES ('r1','k1','npm test',1,0,'Конец',50,?,1,1,'seed')`, [JSON.stringify(digest)]);
  const packet = specialistPacket(port, readCard(port, "16")!, { reason: "commands", step: 1 }, { runHead: "root", base: "base", diff: "+строка" }, 1, renderCheckFixture)!;
  const [basis, checks, diff] = packet.facts.split("\n");
  expect(JSON.parse(basis!).task).toBe("16");
  expect(JSON.parse(checks!).commands[0].output).toContain("Ожидался объект, получен null");
  expect(JSON.parse(checks!).commands[0].output).toContain("Не показано: 299");
  expect(diff).toBe("+строка");
});
