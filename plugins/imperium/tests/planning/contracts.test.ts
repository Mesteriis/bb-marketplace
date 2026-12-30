// P5-03: сквозной сценарий и гонка на настоящей базе (два соединения, адаптер хоста), неизменность запроса изменения (3).
// Лежит в `tests/`: файловая база и чтение исходников модуля.
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { acceptContract, draftContract, type Caller } from "../../src/core/planning/contract.ts";
import { withdrawRequirement } from "../../src/core/planning/decisions.ts";
import { addRequirement } from "../../src/core/planning/requirements.ts";
import { runMigrations } from "../../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { StorageBusyError, type SqlPort } from "../../src/core/storage/sql-port.ts";
import { createUnitOfWork, type Tx } from "../../src/core/storage/unit-of-work.ts";
import { withFileDatabases } from "../support/sqlite-file-port.ts";

let events = 0;
const caller = (expectedRev: number): Caller => ({
  campaignId: "c1", expectedRev, now: 100, actor: { kind: "user", id: "owner" },
  event: { id: `e${++events}`, originNodeId: "node-1", correlationId: "r" },
});
const DRAFT = { purpose: "Пульт", scenarios: ["Старт"], configurations: [], delivery: "BB", authority: "чтение", exclusions: [], acceptance: ["Открывается"] };
const unit = (port: SqlPort) => createUnitOfWork(port, () => null);
const run = <T>(port: SqlPort, fn: (tx: Tx) => T) => unit(port).run(fn, { immediate: true });
const rows = (port: SqlPort, table: string) => port.all(`SELECT * FROM ${table} ORDER BY 1`);

function withCampaign(fn: (first: SqlPort, second: SqlPort) => void) {
  withFileDatabases((first, second) => {
    expect(runMigrations({ holdBreaking: false, port: first.port, host: first.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
    first.port.run("INSERT INTO campaign (id, project_id, title, state, rev, created_at, updated_at, created_by) VALUES ('c1', 'p', 't', 'active', 5, 1, 1, 'seed')");
    fn(first.port, second.port);
  });
}

describe("контракт на настоящей базе", () => {
  it("сквозной литерал виден другому соединению: rev 6, затем 7", () => {
    withCampaign((first, second) => {
      expect(run(first, (tx) => draftContract(tx, caller(5), { id: "r1" }, DRAFT)))
        .toEqual({ ok: true, value: { ok: true, value: { revisionId: "r1", revNo: 1, previousId: null, campaignRev: 6 } } });
      expect(run(first, (tx) => acceptContract(tx, caller(6), { decisionId: "d1", planRevisionId: "p1" }, { draft_id: "r1", basis: "Проверено" })))
        .toEqual({ ok: true, value: { ok: true, value: {
          revisionId: "r1", decisionId: "d1", planRevisionId: "p1", planRevNo: 1, previousPlanRevisionId: null, campaignRev: 7,
        } } });
      expect(second.get("SELECT contract_rev_id, rev FROM campaign")).toEqual({ contract_rev_id: "r1", rev: 7 });
      expect(second.get("SELECT status FROM product_contract_revision")).toEqual({ status: "accepted" });
      expect(second.get("SELECT rev_no, change_request_id, diff_json FROM plan_revision"))
        .toEqual({ rev_no: 1, change_request_id: null, diff_json: '{"from":null,"to":"r1","added":[],"withdrawn":[]}' });
    });
  });

  it("(3) запрос изменения, на который ссылается черновик, остаётся тем же побайтно", () => {
    withCampaign((first) => {
      first.run(`INSERT INTO change_request (id, campaign_id, source_command_id, kind, state, impact_json, created_at, updated_at, created_by)
        VALUES ('cr1', 'c1', 'cmd', 'proposal', 'received', '{"a":1}', 1, 1, 'seed')`);
      const before = JSON.stringify(rows(first, "change_request"));
      expect(run(first, (tx) => draftContract(tx, caller(5), { id: "r1" }, { ...DRAFT, change_request_id: "cr1" }))).toMatchObject({ value: { ok: true } });
      run(first, (tx) => addRequirement(tx, caller(6), { id: "q1" }, { draft_id: "r1", code: "R1", text: "Открывается" }));
      run(first, (tx) => withdrawRequirement(tx, caller(7), { decisionId: "d0" }, { draft_id: "r1", requirement_id: "q1", basis: "x" }));
      run(first, (tx) => acceptContract(tx, caller(8), { decisionId: "d1", planRevisionId: "p1" }, { draft_id: "r1", basis: "x" }));
      expect(JSON.stringify(rows(first, "change_request"))).toBe(before);
      expect(first.get("SELECT change_request_id FROM plan_revision")).toEqual({ change_request_id: "cr1" });
    });
  });

  it.each(["первое", "второе"])("(6) гонка при ревизии 6, начинает %s соединение: один успех, один conflict", (winner) => {
    withCampaign((first, second) => {
      run(first, (tx) => draftContract(tx, caller(5), { id: "r1" }, DRAFT));
      const [win, lose] = winner === "первое" ? [first, second] : [second, first];
      const add = (id: string) => (tx: Tx) => addRequirement(tx, caller(6), { id }, { draft_id: "r1", code: id, text: "t" });
      // Пока первая команда держит запись, вторая не может начать свою.
      const won = run(win, (tx) => {
        const value = add("q1")(tx);
        expect(() => run(lose, add("q2"))).toThrow(StorageBusyError);
        return value;
      });
      expect(won).toMatchObject({ ok: true, value: { ok: true } });
      expect(run(lose, add("q2"))).toMatchObject({ ok: false, error: { code: "conflict" } });
      expect(first.all("SELECT id FROM requirement")).toEqual([{ id: "q1" }]);
      expect(first.get("SELECT rev FROM campaign")).toEqual({ rev: 7 });
      expect(first.all("SELECT action FROM event ORDER BY origin_seq")).toEqual([{ action: "contract.drafted" }, { action: "requirement.added" }]);
    });
  });

  it("(2) прямого удаления функции модуля не дают", () => {
    const dir = new URL("../../src/core/planning/", import.meta.url);
    const sources = readdirSync(dir).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
    expect(sources.sort()).toEqual(["apply-change.ts", "contract.ts", "decisions.ts", "impact.ts", "plan-revision.ts", "project-map-refresh.ts", "requirements.ts", "reword.ts"]);
    for (const file of sources) expect(readFileSync(new URL(file, dir), "utf8"), file).not.toMatch(/\bDELETE\s+FROM\b/i);
  });
});
