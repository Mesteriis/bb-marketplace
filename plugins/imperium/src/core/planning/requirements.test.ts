// P5-03: добавление требования в черновик контракта — строки 1–5 и 9–11 таблицы исходов.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, type Kit } from "../../../tests/support/ops-kit.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import type { Caller } from "./contract.ts";
import { addRequirement } from "./requirements.ts";

let kit: Kit;
let events = 0;

const caller = (expectedRev: number, campaignId = "c1"): Caller => ({
  campaignId, expectedRev, now: 100, actor: { kind: "user", id: "owner" },
  event: { id: `e${++events}`, originNodeId: "node-1", correlationId: "r" },
});
const INPUT = { draft_id: "r1", code: "R1", text: "Открывается" };
const add = (rev: number, input: unknown = INPUT, id = "q1", campaign = "c1") =>
  (tx: Tx) => addRequirement(tx, caller(rev, campaign), { id }, input);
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
const requirementRow = (id: string, code: string, revision: string, status = "active", campaignId = "c1") => kit.st.port.run(
  "INSERT INTO requirement (id, campaign_id, code, text, status, contract_rev_id, created_at, updated_at, created_by) VALUES (?, ?, ?, 't', ?, ?, 1, 1, 'seed')",
  [id, campaignId, code, status, revision]);

beforeEach(() => {
  kit = createOpsKit();
  kit.seedCampaign("c1");
  kit.seedCampaign("c2");
  kit.st.port.run("UPDATE campaign SET rev = 6 WHERE id = 'c1'");
  revisionRow("r1", "c1", 1, "draft");
});
afterEach(() => kit.close());

describe("addRequirement", () => {
  it("строка 11, (2): строка active в черновике, campaign.rev = 7, одно событие без текста требования", () => {
    expect(unit(add(6))).toEqual({ ok: true, value: { ok: true, value: { requirementId: "q1", campaignRev: 7 } } });
    expect(kit.rows("SELECT id, campaign_id, code, text, status, contract_rev_id, rev, created_at, created_by FROM requirement")).toEqual([
      { id: "q1", campaign_id: "c1", code: "R1", text: "Открывается", status: "active", contract_rev_id: "r1", rev: 1, created_at: 100, created_by: "owner" },
    ]);
    expect(kit.rows("SELECT action, payload_json, entity_refs_json FROM event")).toEqual([{
      action: "requirement.added", payload_json: '{"code":"R1","draft_id":"r1","requirement_id":"q1"}',
      entity_refs_json: '[{"id":"c1","rev":7,"type":"campaign"},{"id":"q1","rev":1,"type":"requirement"}]',
    }]);
  });

  it.each<[string, unknown]>([
    ["пустое", {}], ["без code", { draft_id: "r1", text: "x" }], ["text пуст", { ...INPUT, text: " " }],
    ["лишнее поле", { ...INPUT, status: "withdrawn" }], ["null", null],
  ])("строка 1: %s — invalid_payload", (_name, input) => {
    refused(add(6, input), "invalid_payload");
  });

  it("строка 2: кампании нет", () => {
    refused(add(6, INPUT, "q1", "нет"), "campaign_not_found");
  });

  it("строка 3: черновик другой кампании или несуществующий — scope_mismatch", () => {
    revisionRow("x1", "c2", 1, "draft");
    refused(add(6, { ...INPUT, draft_id: "x1" }), "scope_mismatch");
    refused(add(6, { ...INPUT, draft_id: "нет" }), "scope_mismatch");
  });

  it("строка 4: устаревшая ревизия — conflict", () => {
    const before = snapshot();
    expect(unit(add(5))).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(snapshot()).toEqual(before);
  });

  it.each([["completed", "campaign_completed"], ["cancelled", "campaign_state_invalid"], ["paused", "campaign_paused"]])(
    "строка 5: кампания %s", (state, code) => {
      kit.st.port.run("UPDATE campaign SET state = ? WHERE id = 'c1'", [state]);
      refused(add(6), code);
    });

  it("строка 10, (2): активный код уже есть — requirement_conflict, и в прежней принятой ревизии", () => {
    expect(unit(add(6))).toMatchObject({ value: { ok: true } });
    refused(add(7, INPUT, "q2"), "requirement_conflict");
    revisionRow("r0", "c1", 2, "accepted");
    requirementRow("q0", "R0", "r0");
    refused(add(7, { ...INPUT, code: "R0" }, "q2"), "requirement_conflict");
  });

  it("(9) сбой записи события — ни требования, ни роста campaign.rev", () => {
    kit.st.port.run("CREATE TRIGGER broken_journal BEFORE INSERT ON event BEGIN SELECT RAISE(ABORT, 'журнал'); END");
    const before = snapshot();
    expect(unit(add(6))).toMatchObject({ ok: false, error: { code: "constraint_violation" } });
    expect(snapshot()).toEqual(before);
  });

  it("код отозванного требования и код другой кампании свободны", () => {
    requirementRow("q0", "R1", "r1", "withdrawn");
    requirementRow("x0", "R2", "x1", "active", "c2");
    expect(unit(add(6))).toMatchObject({ value: { ok: true } });
    expect(unit(add(7, { ...INPUT, code: "R2" }, "q2"))).toMatchObject({ value: { ok: true } });
  });

  it("строка 9 раньше строки 10: принятая цель с занятым кодом — immutable_revision", () => {
    requirementRow("q0", "R1", "r1");
    kit.st.port.run("UPDATE product_contract_revision SET status = 'accepted' WHERE id = 'r1'");
    refused(add(6), "immutable_revision");
  });
});
