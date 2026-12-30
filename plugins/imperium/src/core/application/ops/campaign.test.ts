// P3B-04: операции кампаний — pause, resume, finish (проверка 4, R13-11, R13-12).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandActor } from "../envelope.ts";
import { agent, ANON, createOpsKit, OWNER, type Kit } from "../../../../tests/support/ops-kit.ts";

let k: Kit;
beforeEach(() => {
  k = createOpsKit();
  k.seedCampaign("c1");
  k.seedTask("t1");
});
afterEach(() => k.close());

const op = (name: string, actor: CommandActor = OWNER, scope: Record<string, string> = { campaign: "c1" }, expected_rev?: number) =>
  k.execute(name, { scope, actor, ...(expected_rev === undefined ? {} : { expected_rev }) });
const state = () => k.row<{ state: string; rev: number }>("SELECT state, rev FROM campaign WHERE id = 'c1'");
const code = (r: { error?: { code: string } }) => r.error?.code;

describe("campaign.pause / resume", () => {
  it("A0 ставит паузу сразу; в журнале — неподтверждённая пауза и claimed_thread", () => {
    const r = op("campaign.pause", { ...ANON, thread_ref: { nodeId: "node-1", localId: "th-7" } });
    expect(r.status).toBe("ok");
    expect(r.entity_refs).toEqual([{ type: "campaign", id: "c1", rev: 2 }]);
    expect(state()).toEqual({ state: "paused", rev: 2 });
    const payload = JSON.parse((k.row<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'campaign.pause'") as { payload_json: string }).payload_json);
    expect(payload).toMatchObject({ pause_by: "unverified", claimed_thread: { nodeId: "node-1", localId: "th-7" } });
  });
  it("пауза владельца с OwnerProof помечена owner_signed", () => {
    op("campaign.pause");
    const payload = JSON.parse((k.row<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'campaign.pause'") as { payload_json: string }).payload_json);
    expect(payload.pause_by).toBe("owner_signed");
  });
  it("пауза не ставится повторно и не ставится на неактивную кампанию", () => {
    op("campaign.pause");
    expect(code(op("campaign.pause"))).toBe("campaign_state_invalid");
    k.seedCampaign("c2", { state: "draft" });
    expect(code(op("campaign.pause", OWNER, { campaign: "c2" }))).toBe("campaign_state_invalid");
    expect(state()?.rev).toBe(2);
  });
  it("A0 не возобновляет; A2 также не возобновляет", () => {
    op("campaign.pause", ANON);
    const r = op("campaign.resume", ANON);
    expect(code(r)).toBe("unknown_operation");
    expect(code(op("campaign.resume"))).toBe("unknown_operation");
    expect(state()).toEqual({ state: "paused", rev: 2 });
  });
  it("координатор чужую паузу кампании не снимает; тот же субъект в том же треде — тоже", () => {
    op("campaign.pause", agent("worker"));
    expect(code(op("campaign.resume", agent("coord")))).toBe("unknown_operation");
    expect(code(op("campaign.resume", agent("worker", "A1attested", "th-other")))).toBe("unknown_operation");
    expect(code(op("campaign.resume", agent("worker")))).toBe("unknown_operation");
    expect(state()).toEqual({ state: "paused", rev: 2 });
  });
  it("пауза владельца с подписью не снимается агентом даже тем же именем", () => {
    op("campaign.pause");
    expect(code(op("campaign.resume", agent("owner")))).toBe("unknown_operation");
  });
  it("возобновление активной кампании отключено; чужой проект и нет области — отказ", () => {
    expect(code(op("campaign.resume"))).toBe("unknown_operation");
    expect(code(op("campaign.pause", OWNER, { campaign: "c1", project: "p2" }))).toBe("scope_mismatch");
    expect(code(op("campaign.pause", OWNER, {}))).toBe("scope_required");
    expect(code(op("campaign.pause", OWNER, { campaign: "zz" }))).toBe("campaign_not_found");
    expect(op("campaign.pause", OWNER, { campaign: "c1" }, 9).status).toBe("conflict");
  });
});

describe("тред паузы кампании (T558-02)", () => {
  it("пауза без ссылки на тред не снимается агентом даже тем же именем", () => {
    const { thread_ref: _t, ...noThread } = agent("lead");
    op("campaign.pause", noThread as CommandActor);
    expect(code(op("campaign.resume", agent("lead")))).toBe("unknown_operation");
    expect(code(op("campaign.resume", noThread as CommandActor))).toBe("unknown_operation");
    expect(code(op("campaign.resume"))).toBe("unknown_operation");
  });
});

describe("campaign.finish (проверка 4, R13-11)", () => {
  it("завершает активную и приостановленную кампанию", () => {
    expect(op("campaign.finish").status).toBe("ok");
    expect(state()).toEqual({ state: "completed", rev: 2 });
    k.seedCampaign("c2", { state: "paused" });
    expect(op("campaign.finish", OWNER, { campaign: "c2" }).status).toBe("ok");
  });
  it("после finish task.assign → campaign_completed, новых назначений нет", () => {
    op("campaign.finish");
    const r = k.execute("task.assign", { scope: { task: "t1" }, payload: { profile_revision_id: "r", assignee_node_id: "n" } });
    expect([r.status, code(r)]).toEqual(["rejected", "campaign_completed"]);
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM assignment")?.n).toBe(0);
    expect(code(k.execute("task.create", { scope: { campaign: "c1" }, payload: { title: "x" } }))).toBe("campaign_completed");
  });
  it("повторно и из draft не завершается; A0 завершить не может, агент A1 может", () => {
    expect(code(op("campaign.finish", ANON))).toBe("permission_denied");
    expect(op("campaign.finish", agent("lead")).status).toBe("ok");
    expect(code(op("campaign.finish"))).toBe("campaign_state_invalid");
    k.seedCampaign("c2", { state: "draft" });
    expect(code(op("campaign.finish", OWNER, { campaign: "c2" }))).toBe("campaign_state_invalid");
  });
});
