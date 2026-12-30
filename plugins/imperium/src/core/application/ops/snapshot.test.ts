// P3B-04, `loadSnapshot` (T257 R-10): слои профиля через порт, факты автора, приёмки и паузы — из базы; без слоёв право не выдаётся.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandActor } from "../envelope.ts";
import type { GuardRequest } from "../execute.ts";
import { check } from "../permissions/guard.ts";
import { agent as kitAgent, ANON, createOpsKit, OPEN_LAYERS, OWNER, type Kit } from "../../../../tests/support/ops-kit.ts";
import { createSnapshotLoader, loadFacts } from "./snapshot.ts";

/** Агент с постоянным идентификатором (P3B-05b): без признака приёмка агентом недоказуема. */
const agent = (...args: Parameters<typeof kitAgent>): CommandActor => ({ ...kitAgent(...args), id_permanent: true });

let k: Kit;
beforeEach(() => {
  k = createOpsKit();
  // Свой узел: свидетельства журнала принимаются только от него (P3B-04f, D322 а).
  k.st.port.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('node_id','node-1',1,1,'seed')");
  k.seedCampaign("c1");
  k.seedTask("t1", { phase: "work", created_by: "author-1" });
});
afterEach(() => k.close());

const request = (action: string, name: string, scope: GuardRequest["scope"], actor: CommandActor = OWNER): GuardRequest => ({
  action, name, scope, actor, attemptId: undefined, now: 1, reader: k.st.port,
});

describe("слои профиля", () => {
  it("без порта слоёв право не выдаётся никому: слой роли пуст", () => {
    k.close();
    k = createOpsKit({ noProfilePort: true });
    k.seedCampaign("c1");
    k.seedTask("t1");
    const r = k.execute("view.filter", { scope: { project: "p1" }, actor: OWNER });
    expect(r).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "not_granted", layer: "role" } } });
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM event")?.n).toBe(0);
  });
  it("порт не знает профиля субъекта — тот же отказ", () => {
    k.close();
    k = createOpsKit({ profile: () => undefined });
    k.seedCampaign("c1");
    expect(k.execute("campaign.pause", { scope: { campaign: "c1" } }).error?.params.reason).toBe("not_granted");
  });
  it("слои порта действуют: роль разрешает только просмотр, правку — нет", () => {
    k.close();
    const role = { allow: [{ action: "task.view" as const }] };
    k = createOpsKit({ profile: () => ({ layers: { ...OPEN_LAYERS, role }, invariantClass: "ordinary" }) });
    k.seedCampaign("c1");
    k.seedTask("t1");
    expect(k.execute("view.filter", { scope: { project: "p1" }, actor: ANON }).status).toBe("ok");
    expect(k.execute("task.update", { scope: { task: "t1" }, payload: { title: "x" } }).error?.params).toMatchObject({ reason: "not_granted", layer: "role" });
  });
  it("право по области проекта: команда без проекта в области его не получает", () => {
    k.close();
    const project = { allow: [{ action: "task.update" as const, scope: { project: "p1" } }] };
    k = createOpsKit({ profile: () => ({ layers: { ...OPEN_LAYERS, project }, invariantClass: "ordinary" }) });
    k.seedCampaign("c1");
    k.seedTask("t1");
    expect(k.execute("task.update", { scope: { task: "t1" }, payload: { title: "x" } }).error?.params.reason).toBe("not_granted");
    expect(k.execute("task.update", { scope: { task: "t1", project: "p1" }, payload: { title: "x" } }).status).toBe("ok");
  });
  it("класс инварианта и профиль проходят в снимок как есть", () => {
    const load = createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "supervision", profileId: "prof-9" }) });
    expect(load(request("task.view", "view.filter", { project: "p1" }))).toMatchObject({ invariantClass: "supervision", profileId: "prof-9" });
  });
});

describe("факты разделения обязанностей", () => {
  it("criteria.modify: автор задачи — created_by; нет задачи — факта нет", () => {
    expect(loadFacts(request("criteria.modify", "x", { task: "t1" }))).toEqual({ taskAuthor: { actor_id: "author-1" } });
    expect(loadFacts(request("criteria.modify", "x", { task: "zz" }))).toBeUndefined();
    expect(loadFacts(request("criteria.modify", "x", {}))).toBeUndefined();
  });
  async function completeReview() {
    k.seedAttempt("t1", "att-dev", "running");
    k.execute("task.transition", { scope: { task: "t1" }, payload: { to: "review" }, actor: agent("dev") });
    k.st.port.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'att-dev'");
    k.st.port.run("INSERT INTO agent_profile_revision (id,profile_id,rev_no,state,content_hash,body_json,created_at,updated_at,created_by) VALUES ('rev-1','prof-exec',1,'published','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','{}',1,1,'seed')");
    const { recordExecutor } = await import("./authors.ts");
    k.uow.run(tx => recordExecutor(tx, {
      id: "ev", originNodeId: "node-1", sourceTs: 1, receivedTs: 1, actor: { kind: "user", id: "owner" }, correlationId: "c",
    }, { task_id: "t1", assignment_id: "as-t1", attempt_id: "att-dev", actor_id: "worker" }));
  }
  it.each(["review.verify", "acceptance.record"])("N02 D186: %s до и после удаления попытки", async action => {
    const req = request(action, "x", { task: "t1" }, agent("rev"));
    expect(loadFacts(req)).toBeUndefined();
    await completeReview();
    const decision = (controllerNodeId?: string) => {
      const snapshot = createSnapshotLoader({ controllerNodeId, profileLayers: () => ({
        layers: OPEN_LAYERS, invariantClass: "ordinary", profileId: "prof-rev",
      }) })(req);
      return check({ actor: req.actor, attemptId: "att-rev", action, scope: req.scope, now: 1,
        snapshot, ownerConfigured: true, ownerProofEnabled: true });
    };
    expect(loadFacts(req)).toBeUndefined();
    expect(decision()).toEqual({ allowed: false, code: "snapshot_unavailable" });
    expect(loadFacts(req, "node-1")?.resultAuthors).toEqual(expect.arrayContaining([
      { actor_id: "dev", profile_id: "prof-dev", attempt_id: "att-dev" },
      { actor_id: "worker", attempt_id: "att-dev" },
      { profile_id: "prof-exec", attempt_id: "att-dev" },
    ]));
    expect(decision("node-1").allowed).toBe(true);
    // Сохранившийся отправитель не заменяет утраченную попытку.
    k.st.port.run("UPDATE task SET current_attempt_id=NULL WHERE id='t1'");
    k.st.port.run("DELETE FROM execution_attempt WHERE id='att-dev'");
    expect(loadFacts(req, "node-1")).toBeUndefined();
    expect(decision("node-1")).toEqual({ allowed: false, code: "snapshot_unavailable" });
  });
  it("G01: автор не проверяет собственную работу, независимый агент проверяет (через check)", async () => {
    await completeReview();
    const snapshot = createSnapshotLoader({ controllerNodeId: "node-1", profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary", profileId: "prof-x" }) })(request("review.verify", "review.verify", { task: "t1" }));
    const verify = (actor: CommandActor) => check({
      actor, attemptId: actor.attempt_id, action: "review.verify", scope: { task: "t1" }, now: 1, snapshot, ownerConfigured: true, ownerProofEnabled: true,
    });
    expect(verify({ ...agent("dev"), env_mode: "P" })).toEqual({ allowed: false, code: "separation_violation" });
    expect(verify({ ...agent("rev"), env_mode: "P" }).allowed).toBe(true);
    expect(verify({ ...kitAgent("qa"), env_mode: "P" })).toEqual({ allowed: false, code: "identity_not_permanent" });
  });
  it("task.resume: паузы нет — null; пауза задачи и кампании — по событию постановки", () => {
    const resume = (name: string, scope: GuardRequest["scope"]) => loadFacts(request("task.resume", name, scope));
    expect(resume("task.resume", { task: "t1" })).toEqual({ pause: null });
    expect(resume("task.resume", { task: "zz" })).toEqual({ pause: null });
    k.execute("task.pause", { scope: { task: "t1" }, actor: agent("worker") });
    expect(resume("task.resume", { task: "t1" })).toEqual({ pause: { by: "unverified", setBy: { actor_id: "worker" } } });
    expect(k.execute("task.resume", { scope: { task: "t1" }, actor: OWNER }).error?.code).toBe("unknown_operation");
    k.execute("task.pause", { scope: { task: "t1" }, actor: OWNER });
    expect(resume("task.resume", { task: "t1" })).toEqual({ pause: { by: "owner_signed", setBy: { actor_id: "owner" } } });
    expect(resume("campaign.resume", { campaign: "c1" })).toEqual({ pause: null });
    k.execute("campaign.pause", { scope: { campaign: "c1" }, actor: ANON });
    expect(resume("campaign.resume", { campaign: "c1" })).toEqual({ pause: { by: "unverified", setBy: { actor_id: "cli-unverified" } } });
  });
  it("пауза без события постановки: неподписанную причину определить нельзя — факта нет (guard откажет)", () => {
    k.st.port.run("UPDATE task SET availability = 'paused', block_reason = 'paused_unverified' WHERE id = 't1'");
    expect(loadFacts(request("task.resume", "task.resume", { task: "t1" }))).toBeUndefined();
    expect(k.execute("task.resume", { scope: { task: "t1" }, actor: agent("coord") }).error?.code).toBe("unknown_operation");
  });
  it("другие действия фактов не требуют", () => {
    expect(loadFacts(request("task.view", "view.filter", { project: "p1" }))).toBeUndefined();
  });
});
