// P5-03: отзыв требования из черновика решением с основанием — строки 1–5 и 9–11 таблицы исходов, проверка (2).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, type Kit } from "../../../tests/support/ops-kit.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import type { Caller } from "./contract.ts";
import { withdrawRequirement } from "./decisions.ts";

let kit: Kit;
let events = 0;

const caller = (expectedRev: number, campaignId = "c1"): Caller => ({
  campaignId, expectedRev, now: 100, actor: { kind: "user", id: "owner" },
  event: { id: `e${++events}`, originNodeId: "node-1", correlationId: "r" },
});
const INPUT = { draft_id: "r1", requirement_id: "q1", basis: "Передумали" };
const withdraw = (rev: number, input: unknown = INPUT, decisionId = "d1", campaign = "c1") =>
  (tx: Tx) => withdrawRequirement(tx, caller(rev, campaign), { decisionId }, input);
const unit = <T>(fn: (tx: Tx) => T) => kit.uow.run(fn);
const TABLES = ["campaign", "product_contract_revision", "requirement", "decision", "event"];
const snapshot = () => Object.fromEntries(TABLES.map((table) => [table, kit.rows(`SELECT * FROM ${table} ORDER BY 1`)]));
function refused(fn: (tx: Tx) => unknown, code: string) {
  const before = snapshot();
  expect(unit(fn)).toEqual({ ok: true, value: { ok: false, code } });
  expect(snapshot()).toEqual(before);
}
const revisionRow = (id: string, campaignId: string, revNo: number, status: string) => kit.st.port.run(
  "INSERT INTO product_contract_revision (id, campaign_id, rev_no, status, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 1, 1, 'seed')",
  [id, campaignId, revNo, status]);
const requirementRow = (id: string, revision: string | null, status = "active", campaignId = "c1") => kit.st.port.run(
  "INSERT INTO requirement (id, campaign_id, code, text, status, contract_rev_id, created_at, updated_at, created_by) VALUES (?, ?, ?, 't', ?, ?, 1, 1, 'seed')",
  [id, campaignId, id, status, revision]);

beforeEach(() => {
  kit = createOpsKit();
  kit.seedCampaign("c1");
  kit.seedCampaign("c2");
  kit.st.port.run("UPDATE campaign SET rev = 6 WHERE id = 'c1'");
  revisionRow("r1", "c1", 1, "draft");
  requirementRow("q1", "r1");
});
afterEach(() => kit.close());

describe("withdrawRequirement", () => {
  it("строка 11, (2): withdrawn, rev = 2, одна строка decision, строка требования на месте", () => {
    expect(unit(withdraw(6))).toEqual({ ok: true, value: { ok: true, value: { requirementId: "q1", decisionId: "d1", campaignRev: 7 } } });
    expect(kit.rows("SELECT id, status, rev, contract_rev_id, text, updated_at FROM requirement")).toEqual([
      { id: "q1", status: "withdrawn", rev: 2, contract_rev_id: "r1", text: "t", updated_at: 100 },
    ]);
    expect(kit.rows("SELECT id, campaign_id, kind, subject_json, basis, authorized_by, affected_json, decided_at FROM decision")).toEqual([{
      id: "d1", campaign_id: "c1", kind: "requirement_withdraw", subject_json: '{"draft_id":"r1","requirement_id":"q1"}',
      basis: "Передумали", authorized_by: "user", affected_json: '["q1"]', decided_at: 100,
    }]);
    expect(kit.rows("SELECT action, payload_json, entity_refs_json FROM event")).toEqual([{
      action: "requirement.withdrawn", payload_json: '{"decision_id":"d1","draft_id":"r1","requirement_id":"q1"}',
      entity_refs_json: '[{"id":"c1","rev":7,"type":"campaign"},{"id":"q1","rev":2,"type":"requirement"},{"id":"d1","rev":1,"type":"decision"}]',
    }]);
  });

  it.each<[string, unknown]>([
    ["без основания", { draft_id: "r1", requirement_id: "q1" }], ["основание пустое", { ...INPUT, basis: "  " }],
    ["пустое", {}], ["лишнее поле", { ...INPUT, delete: true }], ["null", null],
  ])("строка 1, (2): %s — invalid_payload", (_name, input) => {
    refused(withdraw(6, input), "invalid_payload");
  });

  it("строка 1: пустой идентификатор решения", () => {
    refused(withdraw(6, INPUT, ""), "invalid_payload");
  });

  it("строка 2: кампании нет", () => {
    refused(withdraw(6, INPUT, "d1", "нет"), "campaign_not_found");
  });

  it("строка 3: черновик или требование другой кампании, несуществующие — scope_mismatch", () => {
    revisionRow("x1", "c2", 1, "draft");
    requirementRow("x9", "x1", "active", "c2");
    refused(withdraw(6, { ...INPUT, draft_id: "x1" }), "scope_mismatch");
    refused(withdraw(6, { ...INPUT, requirement_id: "x9" }), "scope_mismatch");
    refused(withdraw(6, { ...INPUT, draft_id: "нет" }), "scope_mismatch");
    refused(withdraw(6, { ...INPUT, requirement_id: "нет" }), "scope_mismatch");
  });

  it("строка 4: устаревшая ревизия — conflict", () => {
    const before = snapshot();
    expect(unit(withdraw(5))).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(snapshot()).toEqual(before);
  });

  it.each([["completed", "campaign_completed"], ["cancelled", "campaign_state_invalid"], ["paused", "campaign_paused"]])(
    "строка 5: кампания %s", (state, code) => {
      kit.st.port.run("UPDATE campaign SET state = ? WHERE id = 'c1'", [state]);
      refused(withdraw(6), code);
    });

  it.each(["accepted", "superseded"])("строка 9: требование уже %s контракта из нового черновика не отзывается", (status) => {
    revisionRow("r0", "c1", 2, status);
    requirementRow("q0", "r0");
    refused(withdraw(6, { ...INPUT, requirement_id: "q0" }), "immutable_revision");
    refused(withdraw(6, { ...INPUT, draft_id: "r0", requirement_id: "q0" }), "immutable_revision");
  });

  it("требование без черновика — не требование этого черновика: scope_mismatch", () => {
    requirementRow("q0", null);
    refused(withdraw(6, { ...INPUT, requirement_id: "q0" }), "scope_mismatch");
  });

  it("строка 9 раньше строки 10: уже отозванное требование принятой ревизии — immutable_revision", () => {
    revisionRow("r0", "c1", 2, "accepted");
    requirementRow("q0", "r0", "withdrawn");
    refused(withdraw(6, { ...INPUT, requirement_id: "q0" }), "immutable_revision");
  });

  it("(9) сбой записи события — ни решения, ни отзыва, campaign.rev прежняя", () => {
    kit.st.port.run("CREATE TRIGGER broken_journal BEFORE INSERT ON event BEGIN SELECT RAISE(ABORT, 'журнал'); END");
    const before = snapshot();
    expect(unit(withdraw(6))).toMatchObject({ ok: false, error: { code: "constraint_violation" } });
    expect(snapshot()).toEqual(before);
  });

  it("строка 10: отзыв не действующего — requirement_conflict", () => {
    expect(unit(withdraw(6))).toMatchObject({ value: { ok: true } });
    refused(withdraw(7, INPUT, "d2"), "requirement_conflict");
  });
});

describe("автор решения об отзыве (D560)", () => {
  const by = (actor: unknown, rev = 6, input: unknown = INPUT) => (tx: Tx) =>
    withdrawRequirement(tx, { ...caller(rev), actor: actor as Caller["actor"] }, { decisionId: "d1" }, input);
  const AGENT = { kind: "agent", id: "a1" };

  it("отзывает пользователь u1: authorized_by = user, автор строки — u1", () => {
    expect(unit(by({ kind: "user", id: "u1" }))).toMatchObject({ value: { ok: true } });
    expect(kit.row("SELECT authorized_by, created_by FROM decision")).toEqual({ authorized_by: "user", created_by: "u1" });
  });

  it.each([["агент", AGENT], ["автоматика", { kind: "automation", id: "s1" }]])("строка 5а: отзывает %s — owner_required", (_name, actor) => {
    refused(by(actor), "owner_required");
  });

  it.each<[string, unknown]>([["субъекта нет", undefined], ["без id", { kind: "user" }]])("строка 1: %s — invalid_payload", (_name, actor) => {
    refused(by(actor), "invalid_payload");
  });

  it("строка 5а раньше строк 9 и 10", () => {
    requirementRow("q0", "r1", "withdrawn");
    refused(by(AGENT, 6, { ...INPUT, requirement_id: "q0" }), "owner_required");
    kit.st.port.run("UPDATE product_contract_revision SET status = 'accepted' WHERE id = 'r1'");
    refused(by(AGENT), "owner_required");
  });
});
