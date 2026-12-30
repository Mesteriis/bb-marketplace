// P3B-04: пауза и её снятие (проверки 1–2, §0a.7 №8, `permissions.md` §5б). Ожидаемые значения — литералы карточки.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandActor } from "../envelope.ts";
import { agent, ANON, createOpsKit, OPEN_LAYERS, OWNER, type Kit } from "../../../../tests/support/ops-kit.ts";

let k: Kit;
beforeEach(() => {
  k = createOpsKit();
  k.seedCampaign("c1");
  k.seedTask("t1");
});
afterEach(() => k.close());

const pause = (actor: CommandActor, id = "t1", expected_rev?: number) =>
  k.execute("task.pause", { scope: { task: id }, actor, ...(expected_rev === undefined ? {} : { expected_rev }) });
const resume = (actor: CommandActor, id = "t1") => k.execute("task.resume", { scope: { task: id }, actor });
const assign = () => k.execute("task.assign", { scope: { task: "t1" }, payload: { profile_revision_id: "r", assignee_node_id: "n" } });
const state = (id = "t1") => k.row<{ availability: string; block_reason: string | null; rev: number }>("SELECT availability, block_reason, rev FROM task WHERE id = ?", [id]);
const lastPause = () => JSON.parse((k.row<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'task.pause' ORDER BY seq DESC") as { payload_json: string }).payload_json);
const code = (r: { error?: { code: string } }) => r.error?.code;
/** Открытая зависимость: задача `dep-<id>` в работе, ребро «id зависит от неё». */
const openDependency = (id: string) => {
  k.seedTask(`dep-${id}`, { phase: "work" });
  k.st.port.run("INSERT INTO task_dependency (task_id, depends_on_task_id, kind, created_at, updated_at, created_by) VALUES (?, ?, 'finish_to_start', 1, 1, 'seed')", [id, `dep-${id}`]);
};
const cliWithThread: CommandActor = { ...ANON, thread_ref: { nodeId: "node-1", localId: "th-9" } };

describe("task.pause", () => {
  it("(1) A0 выполняется сразу: paused_unverified и claimed_thread, не от имени владельца", () => {
    const r = pause(cliWithThread);
    expect(r.status).toBe("ok");
    expect(state()).toEqual({ availability: "paused", block_reason: "paused_unverified", rev: 2 });
    expect(lastPause()).toMatchObject({ pause_by: "unverified", claimed_thread: { nodeId: "node-1", localId: "th-9" } });
    expect(k.row<{ actor_json: string }>("SELECT actor_json FROM event WHERE action = 'task.pause'")?.actor_json).toContain('"id":"cli-unverified"');
  });
  it("(1) с OwnerProof — paused_by_owner", () => {
    expect(pause(OWNER).status).toBe("ok");
    expect(state()).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 2 });
    expect(lastPause()).toMatchObject({ pause_by: "owner_signed" });
  });
  it("A2 без подтверждённого OwnerProof за владельца не считается (fail-closed)", () => {
    k.close();
    k = createOpsKit();
    k.seedCampaign("c1");
    k.seedTask("t1");
    // Уровень A2 без проверенного доказательства не выдаёт ни один транспорт: панель без подписи — пользователь A0.
    expect(pause({ ...OWNER, assurance: "A0" }).status).toBe("ok");
    expect(state()?.block_reason).toBe("paused_unverified");
  });
  it("(1) после паузы task.assign → rejected, код соответствует причине", () => {
    pause(ANON);
    expect(code(assign())).toBe("paused_unverified");
    pause(OWNER);
    expect(code(assign())).toBe("paused_by_owner");
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM assignment")?.n).toBe(0);
  });
  it("повторная A0-пауза не понижает паузу владельца и не меняет ревизию; владелец подписывает чужую неподписанную", () => {
    pause(OWNER);
    expect(pause(ANON).status).toBe("ok");
    expect(state()).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 2 });
    k.seedTask("second");
    pause(ANON, "second");
    expect(state("second")?.block_reason).toBe("paused_unverified");
    expect(pause(OWNER, "second").status).toBe("ok");
    expect(state("second")).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 3 });
  });
  it("закрытая задача не ставится на паузу; устаревшая ревизия — conflict", () => {
    k.seedTask("t2", { phase: "cancelled" });
    expect(code(pause(ANON, "t2"))).toBe("task_closed");
    expect(pause(ANON, "t1", 7).status).toBe("conflict");
    expect(state()?.availability).toBe("runnable");
  });
  it("агент A1 claimed ставит паузу (ограничивающее действие входит в закрытый набор)", () => {
    expect(pause(agent("x", "A1claimed")).status).toBe("ok");
  });
});

describe("task.resume (проверка 2 и §5б)", () => {
  it("(2) A0 не снимает паузу: разрешающее действие асимметрично ограничивающему", () => {
    pause(ANON);
    const r = resume(ANON);
    expect(r).toMatchObject({ status: "rejected", error: { code: "unknown_operation", retryable: true } });
    expect(state()).toEqual({ availability: "paused", block_reason: "paused_unverified", rev: 2 });
  });
  it("A2 не снимает ни одну паузу", () => {
    k.seedTask("t2", { availability: "blocked", block_reason: "dependency_open" });
    openDependency("t2");
    pause(ANON, "t2");
    expect(code(resume(OWNER, "t2"))).toBe("unknown_operation");
    expect(state("t2")).toEqual({ availability: "paused", block_reason: "paused_unverified", rev: 2 });
    pause(OWNER);
    expect(code(resume(OWNER))).toBe("unknown_operation");
    expect(state()).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 2 });
  });
  it("после подписи пауза сохраняется", () => {
    k.seedTask("t2", { availability: "needs_context", block_reason: "context_missing" });
    pause(ANON, "t2");
    pause(OWNER, "t2");
    expect(code(resume(OWNER, "t2"))).toBe("unknown_operation");
    expect(state("t2")).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 3 });
  });
  it("тот же субъект с тем же тредом не снимает паузу", () => {
    const coord = agent("coord");
    expect(pause(coord).status).toBe("ok");
    expect(code(resume(coord))).toBe("unknown_operation");
    expect(state()).toEqual({ availability: "paused", block_reason: "paused_unverified", rev: 2 });
  });
  it("тот же субъект с другим claimed_thread не снимает паузу", () => {
    pause(agent("coord", "A1attested", "th-1"));
    const r = resume(agent("coord", "A1attested", "th-2"));
    expect(r).toMatchObject({ status: "rejected", error: { code: "unknown_operation", retryable: true } });
    expect(state()?.availability).toBe("paused");
  });
  it("агент-координатор чужую паузу не снимает", () => {
    pause(agent("worker"));
    const r = resume(agent("coord"));
    expect(r).toMatchObject({ status: "rejected", error: { code: "unknown_operation", retryable: true } });
  });
  it("комиссар (автоматизация) чужую паузу не снимает", () => {
    pause(agent("worker"));
    const r = resume({ kind: "automation", id: "commissar", via: "scheduler", assurance: "internal" });
    expect(r).toMatchObject({ status: "rejected", error: { code: "unknown_operation", retryable: true } });
    expect(state()?.availability).toBe("paused");
  });
  it("комиссар класса supervision (задан явно) чужую паузу не снимает и снятие не происходит", () => {
    k.close();
    k = createOpsKit({ profile: (a) => ({ layers: OPEN_LAYERS, invariantClass: a.kind === "automation" ? "supervision" : "ordinary", profileId: `prof-${a.id}` }) });
    k.seedCampaign("c1");
    k.seedTask("t1");
    pause(OWNER);
    const r = resume({ kind: "automation", id: "commissar", via: "scheduler", assurance: "internal" });
    expect(r).toMatchObject({ status: "rejected", error: { code: "unknown_operation", retryable: true } });
    expect(state()).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 2 });
  });
  it("агент не снимает паузу, поставленную владельцем из UI без подписи, и подписанную тем более", () => {
    pause({ kind: "user", id: "owner", via: "ui", assurance: "A0" });
    expect(code(resume(agent("coord")))).toBe("unknown_operation");
    pause(OWNER);
    expect(code(resume(agent("coord")))).toBe("unknown_operation");
    expect(state()?.block_reason).toBe("paused_by_owner");
  });
  it("даже без паузы операция отключена", () => {
    expect(code(resume(OWNER))).toBe("unknown_operation");
    expect(code(resume(OWNER, "zz"))).toBe("unknown_operation");
  });
});

describe("причины под паузой (T558-02, T557-02)", () => {
  const UNDER: [string, string | null][] = [
    ["runnable", null], ["blocked", "dependency_open"], ["waiting_decision", "approval_required"], ["waiting_decision", "decision_pending"],
    ["waiting_decision", "acceptance_pending"], ["needs_context", "context_missing"], ["unknown", "unknown_attempt_state"], ["unknown", "safe_mode"],
  ];
  it.each(UNDER)("пауза поверх %s/%s, повторные паузы и подпись, снятие отключено", (availability, block_reason) => {
    k.seedTask("tx", { availability, block_reason });
    if (block_reason === "dependency_open") openDependency("tx");
    if (block_reason === "unknown_attempt_state") k.seedAttempt("tx", "att-tx", "unknown");
    pause(ANON, "tx");
    pause(OWNER, "tx");
    pause(OWNER, "tx");
    pause(ANON, "tx");
    expect(state("tx")?.block_reason).toBe("paused_by_owner");
    expect(code(resume(OWNER, "tx"))).toBe("unknown_operation");
    expect(state("tx")).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 3 });
  });
  it("две паузы владельца не допускают снятия", () => {
    k.seedTask("t2", { availability: "blocked", block_reason: "dependency_open" });
    openDependency("t2");
    expect(pause(OWNER, "t2").status).toBe("ok");
    expect(pause(OWNER, "t2").status).toBe("ok");
    expect(code(resume(OWNER, "t2"))).toBe("unknown_operation");
    expect(state("t2")).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 2 });
  });
  it("повторивший и инициатор не снимают паузу", () => {
    pause(agent("worker"));
    expect(pause(agent("coord")).status).toBe("ok");
    expect(code(resume(agent("coord")))).toBe("unknown_operation");
    expect(code(resume(agent("worker")))).toBe("unknown_operation");
  });
  it("нет события постановки паузы — снятие отказано, в runnable молча не переходит", () => {
    k.seedTask("t3", { availability: "paused", block_reason: "paused_by_owner" });
    const r = resume(OWNER, "t3");
    expect(r).toMatchObject({ status: "rejected", error: { code: "unknown_operation", retryable: true } });
    expect(state("t3")).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 1 });
  });
  it("без треда снятие также отключено", () => {
    const { thread_ref: _t, ...noThread } = agent("coord");
    pause(noThread as CommandActor);
    expect(code(resume(agent("coord")))).toBe("unknown_operation");
    expect(code(resume(noThread as CommandActor))).toBe("unknown_operation");
    expect(state()?.availability).toBe("paused");
    expect(code(resume(OWNER))).toBe("unknown_operation");
  });
});

describe("снятие отключено при изменении фактов (T596-03, data-schema §0a.3 п.2)", () => {
  it("появилась неизвестная попытка", () => {
    k.seedTask("t2", { availability: "waiting_decision", block_reason: "approval_required" });
    pause(ANON, "t2");
    k.seedAttempt("t2", "att-new", "unknown");
    expect(code(resume(OWNER, "t2"))).toBe("unknown_operation");
    expect(state("t2")).toEqual({ availability: "paused", block_reason: "paused_unverified", rev: 2 });
  });
  it("зависимость закрылась", () => {
    k.seedTask("t2", { availability: "blocked", block_reason: "dependency_open" });
    openDependency("t2");
    pause(OWNER, "t2");
    k.st.port.run("UPDATE task SET phase = 'accepted' WHERE id = 'dep-t2'");
    expect(code(resume(OWNER, "t2"))).toBe("unknown_operation");
    expect(state("t2")).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 2 });
  });
  it("зависимость открылась", () => {
    pause(OWNER);
    openDependency("t1");
    expect(code(resume(OWNER))).toBe("unknown_operation");
    expect(state()).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 2 });
  });
  it("попытка завершилась", () => {
    k.seedTask("t2", { availability: "unknown", block_reason: "unknown_attempt_state" });
    k.seedAttempt("t2", "att-2", "unknown");
    pause(OWNER, "t2");
    k.st.port.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'att-2'");
    expect(code(resume(OWNER, "t2"))).toBe("unknown_operation");
    expect(state("t2")).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 2 });
  });
  it("неизвестная попытка и открытая зависимость", () => {
    pause(OWNER);
    openDependency("t1");
    k.seedAttempt("t1", "att-1", "unknown");
    expect(code(resume(OWNER))).toBe("unknown_operation");
    expect(state()).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 2 });
  });
  it("указатель на попытку без строки — фактов нет, снятие отказано, пауза сохранена", () => {
    pause(OWNER);
    k.st.port.run("UPDATE task SET current_attempt_id = 'ghost' WHERE id = 't1'");
    const r = resume(OWNER);
    expect(r).toMatchObject({ status: "rejected", error: { code: "unknown_operation", retryable: true } });
    expect(state()?.availability).toBe("paused");
  });
});

describe("повторные паузы не включают снятие (T596-04, T595-02)", () => {
  it.each([499, 500, 501])("пауза владельца, %i повторов с разными командами, отказ снятия владельцем", (repeats) => {
    k.seedTask("t2", { availability: "waiting_decision", block_reason: "approval_required" });
    expect(pause(OWNER, "t2").status).toBe("ok");
    for (let i = 0; i < repeats; i += 1) pause(ANON, "t2");
    expect(state("t2")).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 2 });
    const r = resume(OWNER, "t2");
    expect(r).toMatchObject({ status: "rejected", error: { code: "unknown_operation", retryable: true } });
    expect(state("t2")).toEqual({ availability: "paused", block_reason: "paused_by_owner", rev: 2 });
  }, 120_000);
});
