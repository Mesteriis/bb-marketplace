import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../storage/migrate.ts";
import { MIGRATION_DEFS } from "../storage/migrations/index.ts";
import { createUnitOfWork, type Tx } from "../storage/unit-of-work.ts";
import { recordCandidates } from "./candidate.ts";
import { registerComponent, type ComponentInput, type Write } from "./component.ts";
import { activeDecision, recordDecision, revokeDecision, type DecisionInput } from "./decision.ts";

const C1 = "2".repeat(40);
const CANDIDATE = `donor-a@${C1}`;
const write = (id: string, kind = "user"): Write => ({ at: 300, actor: { kind, id: "owner-1" }, journal: { id, originNodeId: "node-1", correlationId: id } });
const inCommand: Write = { at: 300, actor: { kind: "user", id: "owner-1" }, journal: "command" };
const component = (id: string, extra: Partial<ComponentInput> = {}): ComponentInput => ({
  id, sourceUrl: "https://example.test/a.git", subdir: ".", baselineCommit: "1".repeat(40),
  license: { spdx: "MIT", fileHash: "a".repeat(64) }, importedPaths: [], variant: "mechanism", localPatchesRef: null, ...extra,
});

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  for (const id of ["donor-a", "donor-b"]) {
    run((tx) => registerComponent(tx, component(id), inCommand));
    run((tx) => recordCandidates(tx, { componentId: id, commits: [{ commitId: C1, summary: "s" }] }, inCommand));
  }
  run((tx) => registerComponent(tx, component("donor-c", { license: null }), inCommand));
  run((tx) => recordCandidates(tx, { componentId: "donor-c", commits: [{ commitId: C1, summary: "s" }] }, inCommand));
});
afterEach(() => st.close());

function run<T>(body: (tx: Tx) => T): T {
  const result = createUnitOfWork(st.port, () => null).run(body);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
const decisions = () => st.port.all("SELECT id, candidate_id, decision, analysis_json, decided_by, accepted_in_release FROM upstream_decision ORDER BY rowid");
const events = () => st.port.all<{ action: string }>("SELECT action FROM event ORDER BY origin_seq").map((e) => e.action);
const input: DecisionInput = { componentId: "donor-a", candidateId: CANDIDATE, decisionId: "d1", decision: "deferred", analysis: "позже", migration: false };
const decide = (extra: Partial<DecisionInput> = {}, how: Write = inCommand) => run((tx) => recordDecision(tx, { ...input, ...extra }, how));
const revoke = (decisionId: string, revocationId: string, how: Write = inCommand) =>
  run((tx) => revokeDecision(tx, { componentId: "donor-a", candidateId: CANDIDATE, decisionId, revocationId, reason: "ошибка" }, how));
const active = () => run((tx) => activeDecision(tx, CANDIDATE));

describe("P8-05 (2): решение по коммиту неизменяемо, отмена — новой записью", () => {
  // Решение пишет только команда: событие той же транзакции — у execute.
  it("решение — одна строка; функция событий не пишет", () => {
    expect(decide()).toEqual({ ok: true, value: { ref: { type: "upstream_decision", id: "d1", rev: 1 } } });
    expect(decisions()).toEqual([{
      id: "d1", candidate_id: CANDIDATE, decision: "deferred", analysis_json: '{"text":"позже","migration":false}',
      decided_by: "owner-1", accepted_in_release: null,
    }]);
    expect(events()).toEqual([]);
    expect(active()).toEqual({ id: "d1", decision: "deferred" });
  });

  it("второе решение — отказ, первое не изменено", () => {
    decide();
    expect(decide({ decisionId: "d2", decision: "not_applicable" })).toEqual({ ok: false, error: { code: "upstream_decision_exists" } });
    expect(decisions()).toMatchObject([{ id: "d1", decision: "deferred" }]);
  });

  it("отмена — новая запись; прежняя та же; после отмены решение принимается заново", () => {
    decide();
    const first = decisions();
    expect(revoke("d1", "r1")).toEqual({ ok: true, value: { ref: { type: "upstream_decision", id: "r1", rev: 1 } } });
    expect(decisions()).toEqual([...first, {
      id: "r1", candidate_id: CANDIDATE, decision: "deferred", analysis_json: '{"text":"ошибка","revokes":"d1"}',
      decided_by: "owner-1", accepted_in_release: null,
    }]);
    expect(active()).toBeNull();
    expect(decide({ decisionId: "d2", decision: "not_applicable" }).ok).toBe(true);
    expect(active()).toEqual({ id: "d2", decision: "not_applicable" });
    expect(events()).toEqual([]);
  });

  it.each(["d9", "r1", "d1"])("отменять %s после отмены d1 нечего", (decisionId) => {
    decide();
    revoke("d1", "r1");
    expect(revoke(decisionId, "r2")).toEqual({ ok: false, error: { code: "upstream_decision_not_found" } });
    expect(decisions()).toHaveLength(2);
  });

  it.each([
    ["upstream_component_not_found", { componentId: "donor-z" }],
    ["upstream_candidate_not_found", { candidateId: "donor-a@zzz" }],
    ["upstream_candidate_not_found", { candidateId: `donor-b@${C1}` }],
  ])("%s: %j — без записи", (code, extra) => {
    expect(decide(extra)).toEqual({ ok: false, error: { code } });
    expect(decisions()).toEqual([]);
    expect(events()).toEqual([]);
  });

  it("отмена чужого кандидата — отказ", () => {
    decide();
    const result = run((tx) => revokeDecision(tx, { componentId: "donor-b", candidateId: CANDIDATE, decisionId: "d1", revocationId: "r1", reason: "x" }, inCommand));
    expect(result).toEqual({ ok: false, error: { code: "upstream_candidate_not_found" } });
    expect(decisions()).toHaveLength(1);
  });

  it.each([
    ["decision", { decision: "accepted" as never }],
    ["decisionId", { decisionId: "" }],
    ["acceptedInRelease", { acceptedInRelease: "1.0.0" }],
    ["migration", { migration: undefined as never }],
    ["migration", { migration: "false" as never }],
  ])("недопустимое поле %s (%j) — без записи", (field, extra) => {
    expect(decide(extra)).toEqual({ ok: false, error: { code: "upstream_invalid", field } });
    expect(decisions()).toEqual([]);
    expect(events()).toEqual([]);
  });

  it("повтор идентификатора решения или отмены — отказ кодом, а не сбой базы", () => {
    decide();
    expect(decide({ componentId: "donor-b", candidateId: `donor-b@${C1}` })).toEqual({ ok: false, error: { code: "upstream_invalid", field: "decisionId" } });
    expect(revoke("d1", "d1")).toEqual({ ok: false, error: { code: "upstream_invalid", field: "revocationId" } });
    expect(decisions()).toHaveLength(1);
  });
});

// ── T1302 (ревью T1302, находка 2): любое решение и его отмена — под одним правом (upstream.accept: только владелец). ──
describe("P8-05: решение и отмена — только команда владельца", () => {
  const refuses = (how: Write, code: string) => {
    decide({ decision: "ported" });
    const before = decisions();
    expect(revoke("d1", "r1", how)).toEqual({ ok: false, error: { code } });
    expect(run((tx) => recordDecision(tx, { ...input, componentId: "donor-b", candidateId: `donor-b@${C1}`, decisionId: "d2" }, how))).toEqual({
      ok: false, error: { code },
    });
    expect(decisions()).toEqual(before);
    expect(events()).toEqual([]);
    expect(active()).toEqual({ id: "d1", decision: "ported" });
  };

  it("агент мимо команды не отменяет принятое и не пишет решений", () => refuses(write("ev-1", "agent"), "upstream_port_requires_command"));
  it("владелец мимо команды — тоже нет", () => refuses(write("ev-1"), "upstream_port_requires_command"));
  it.each(["agent", "automation", "peer_node"])("%s и внутри команды — отказ", (kind) => {
    refuses({ ...inCommand, actor: { kind, id: "x" } }, "upstream_owner_only");
  });
});

describe("P8-05 (5): ported — только запись решения с признаком миграции", () => {
  it("пишется с признаком и выпуском", () => {
    expect(decide({ decision: "ported", migration: true, acceptedInRelease: "1.2.0" }).ok).toBe(true);
    expect(decisions()).toMatchObject([{ decision: "ported", analysis_json: '{"text":"позже","migration":true}', accepted_in_release: "1.2.0" }]);
    expect(events()).toEqual([]);
  });

  it("у clean_room перенос кода отклонён", () => {
    expect(decide({ componentId: "donor-c", candidateId: `donor-c@${C1}`, decision: "ported" })).toEqual({
      ok: false, error: { code: "upstream_clean_room_port" },
    });
    expect(decide({ componentId: "donor-c", candidateId: `donor-c@${C1}`, decision: "not_applicable" }).ok).toBe(true);
    expect(decisions()).toHaveLength(1);
  });
});
