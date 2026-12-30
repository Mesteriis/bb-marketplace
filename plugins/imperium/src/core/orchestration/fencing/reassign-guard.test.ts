// P3D-04: условия переназначения изменяющей задачи (ADR-0003 §6, data-schema.md §0a.7 №3, №7). Ожидания — литералы карточки.
import { describe, expect, it } from "vitest";
import { canReassign, type ReassignEvidence, type ReassignTask, type StopEvidence } from "./reassign-guard.ts";

const WRITER: ReassignTask = { id: "t1", sideEffecting: true, reassignOnTimeout: false };
const READER: ReassignTask = { id: "t1", sideEffecting: false, reassignOnTimeout: true };
const NONE: ReassignEvidence = { oldAttemptId: "at1", oldAttemptState: "running", stopConfirmations: [], isolation: null };
const proof = (confidence: string): StopEvidence => ({ kind: "thread_status", status: "stopped", confidence });
const OWNER = { owner: { assurance: "A2", proof_kind: "primary" }, taskId: "t1", attemptId: "at1", riskText: "возможна двойная запись" };
const ev = (over: Partial<ReassignEvidence> & { ownerDecision?: unknown }): ReassignEvidence => ({ ...NONE, ...over });
const DENIED = { outcome: "denied", code: "reassign_denied", reason: "no_stop_proof" };
const OPEN_STATES = ["dispatching", "running", "awaiting_input", "stop_requested", "lost", "unknown"] as const;
const ISOLATION = { branch: "imperium/t1/4.1", environmentId: "env2", oldBranch: "imperium/t1/3.1", oldEnvironmentId: "env1", newFence: { epoch: 4, attempt: 1 }, oldFence: { epoch: 3, attempt: 1 } };

describe("canReassign: пишущая задача (ADR-0003 §6)", () => {
  it.each(OPEN_STATES)("старая попытка %s без (а)/(б)/(в) → denied reassign_denied", (state) => {
    expect(canReassign(WRITER, ev({ oldAttemptState: state }))).toEqual(DENIED);
  });
  it.each(OPEN_STATES)("%s: (а) подтверждение остановки reported → allowed", (state) => {
    expect(canReassign(WRITER, ev({ oldAttemptState: state, stopConfirmations: [proof("reported")] }))).toEqual({ outcome: "allowed", via: "stop_proven" });
  });
  it.each(["observed", "reconciled"])("(а) подтверждение с confidence=%s → allowed", (confidence) => {
    expect(canReassign(WRITER, ev({ stopConfirmations: [proof(confidence)] }))).toEqual({ outcome: "allowed", via: "stop_proven" });
  });
  it.each(OPEN_STATES)("%s: (б) изолированная ветка и отдельный environment → allowed", (state) => {
    expect(canReassign(WRITER, ev({ oldAttemptState: state, isolation: ISOLATION }))).toEqual({ outcome: "allowed", via: "isolated_scope" });
  });
  it.each(OPEN_STATES)("%s: (в) структурный образ решения владельца ничего не разрешает (fail closed)", (state) => {
    expect(canReassign(WRITER, ev({ oldAttemptState: state, ownerDecision: OWNER }))).toEqual(DENIED);
  });

  it("только по timeout: confidence=inferred не доказательство остановки", () => {
    expect(canReassign(WRITER, ev({ stopConfirmations: [proof("inferred")] }))).toEqual(DENIED);
    expect(canReassign(WRITER, ev({ stopConfirmations: [proof("coalesced")] }))).toEqual(DENIED);
  });
  it.each(["failed_infra", "failed_agent"])("обход по таймауту: %s с inferred → denied; с reported/reconciled → allowed", (state) => {
    expect(canReassign(WRITER, ev({ oldAttemptState: state, stopConfirmations: [proof("inferred")] }))).toEqual(DENIED);
    expect(canReassign(WRITER, ev({ oldAttemptState: state, stopConfirmations: [proof("inferred"), proof("reported")] }))).toEqual({ outcome: "allowed", via: "stop_proven" });
    expect(canReassign(WRITER, ev({ oldAttemptState: state, stopConfirmations: [proof("reconciled")] }))).toEqual({ outcome: "allowed", via: "stop_proven" });
  });
  it("stopped без записи подтверждения → denied", () => {
    expect(canReassign(WRITER, ev({ oldAttemptState: "stopped" }))).toEqual(DENIED);
  });
  it("§0a.7 №7: у функции нет входа «фаза задачи», поэтому work→ready охрану не снимает: lost без доказательств → denied", () => {
    expect(canReassign(WRITER, ev({ oldAttemptState: "lost" }))).toEqual(DENIED);
  });
  it("изоляция (б): суффикс ветки — только <fence_epoch>.<fence_attempt> новой попытки; произвольный, чужой и старый fence → denied", () => {
    for (const branch of ["imperium/t1/foo", "imperium/t1/4.2", "imperium/t1/5.1", "imperium/t1/4", "imperium/t1/4.1/x", "imperium/t1/ 4.1", "imperium/t1/04.1", "main"]) {
      expect(canReassign(WRITER, ev({ isolation: { ...ISOLATION, branch } }))).toEqual(DENIED);
    }
    expect(canReassign(WRITER, ev({ isolation: { ...ISOLATION, newFence: { epoch: 3, attempt: 1 }, branch: "imperium/t1/3.1", oldBranch: "x" } }))).toEqual(DENIED);
    expect(canReassign(WRITER, ev({ isolation: { ...ISOLATION, newFence: { epoch: 2, attempt: 9 }, branch: "imperium/t1/2.9" } }))).toEqual(DENIED);
    expect(canReassign(WRITER, ev({ isolation: { ...ISOLATION, newFence: { epoch: 3, attempt: 2 }, branch: "imperium/t1/3.2" } }))).toEqual({ outcome: "allowed", via: "isolated_scope" });
  });
  it("изоляция (б): ветка не из пространства задачи, совпавшая со старой или тот же environment → denied", () => {
    expect(canReassign(WRITER, ev({ isolation: { ...ISOLATION, branch: "imperium/t2/4.1" } }))).toEqual(DENIED);
    expect(canReassign(WRITER, ev({ isolation: { ...ISOLATION, branch: "imperium/t1/3.1" } }))).toEqual(DENIED);
    expect(canReassign(WRITER, ev({ isolation: { ...ISOLATION, branch: "imperium/t1/" } }))).toEqual(DENIED);
    expect(canReassign(WRITER, ev({ isolation: { ...ISOLATION, environmentId: "env1" } }))).toEqual(DENIED);
    expect(canReassign(WRITER, ev({ isolation: { ...ISOLATION, environmentId: "" } }))).toEqual(DENIED);
  });
  it("(в): литерал A2, литерал A2 с proof_kind=session, без proof_kind, A0/A1, привязка верна — отказ во всех случаях", () => {
    const forms: unknown[] = [
      OWNER,
      { ...OWNER, owner: { assurance: "A2", proof_kind: "session" } },
      { ...OWNER, owner: { assurance: "A2" } },
      { ...OWNER, owner: { assurance: "A1", proof_kind: "primary" } },
      { ...OWNER, owner: { assurance: "A0" } },
      { taskId: "t1", attemptId: "at1", riskText: "риск" },
      { ...OWNER, riskText: "   " },
      { ...OWNER, taskId: "t2" },
      { ...OWNER, attemptId: "at0" },
    ];
    for (const d of forms) expect(canReassign(WRITER, ev({ ownerDecision: d as never }))).toEqual(DENIED);
  });
  it("(в) не мешает другим основаниям: с подтверждением остановки по-прежнему allowed stop_proven, а не owner_decision", () => {
    expect(canReassign(WRITER, ev({ stopConfirmations: [proof("reported")], ownerDecision: OWNER }))).toEqual({ outcome: "allowed", via: "stop_proven" });
  });
  it("D-4/мутация 39: событие чужого вида со статусом idle и confidence=reported доказательством не является", () => {
    expect(canReassign(WRITER, ev({ stopConfirmations: [{ kind: "fencing.result_late", status: "idle", confidence: "reported" } as never] }))).toEqual(DENIED);
  });
  it("F-02: доказательство остановки имеет вид — статус треда running или чужой вид события не снимают охрану", () => {
    expect(canReassign(WRITER, ev({ stopConfirmations: [{ kind: "thread_status", status: "running", confidence: "reported" }] }))).toEqual(DENIED);
    expect(canReassign(WRITER, ev({ stopConfirmations: [{ kind: "fencing.result_late", confidence: "reported" } as never] }))).toEqual(DENIED);
    expect(canReassign(WRITER, ev({ stopConfirmations: [{ kind: "thread_status", status: "wat", confidence: "reported" } as never] }))).toEqual(DENIED);
  });
  it.each(["idle", "stopped", "failed"] as const)("F-02: статус треда %s с confidence=reported → stop_proven", (status) => {
    expect(canReassign(WRITER, ev({ stopConfirmations: [{ kind: "thread_status", status, confidence: "reported" }] }))).toEqual({ outcome: "allowed", via: "stop_proven" });
  });
  it("F-02: тред удалён и участник отозван (reconciled) → stop_proven; с confidence=inferred → denied", () => {
    expect(canReassign(WRITER, ev({ stopConfirmations: [{ kind: "thread_removed_participant_revoked", confidence: "reconciled" }] }))).toEqual({ outcome: "allowed", via: "stop_proven" });
    expect(canReassign(WRITER, ev({ stopConfirmations: [{ kind: "thread_removed_participant_revoked", confidence: "inferred" }] }))).toEqual(DENIED);
  });
  it("старая попытка queued или none: внешнего эффекта не было → allowed", () => {
    expect(canReassign(WRITER, ev({ oldAttemptState: "queued" }))).toEqual({ outcome: "allowed", via: "no_effect_yet" });
    expect(canReassign(WRITER, ev({ oldAttemptState: "none" }))).toEqual({ outcome: "allowed", via: "no_effect_yet" });
  });
  it("старая попытка finished (результат принят): остановка не нужна → allowed", () => {
    expect(canReassign(WRITER, ev({ oldAttemptState: "finished" }))).toEqual({ outcome: "allowed", via: "attempt_finished" });
  });
  it("незнакомое состояние попытки → denied (fail-closed), даже при политике и доказательствах (D-4, мутант 11)", () => {
    expect(canReassign(WRITER, ev({ oldAttemptState: "wat" }))).toEqual(DENIED);
    expect(canReassign(READER, ev({ oldAttemptState: "wat" }))).toEqual(DENIED);
    expect(canReassign(WRITER, ev({ oldAttemptState: "wat", stopConfirmations: [proof("reported")] }))).toEqual(DENIED);
  });
  it("D-4: пишущая задача с reassign_on_timeout=true по таймауту НЕ переназначается (мутант 23)", () => {
    expect(canReassign({ ...WRITER, reassignOnTimeout: true }, ev({ oldAttemptState: "lost" }))).toEqual(DENIED);
  });
  it("D-4: задача с reassign_on_timeout, по которой уже шла запись, переназначается по таймауту, если она не пишущая; пишущая — нет", () => {
    expect(canReassign({ id: "t1", sideEffecting: false, reassignOnTimeout: true }, ev({ oldAttemptState: "failed_infra", stopConfirmations: [{ kind: "thread_status", status: "failed", confidence: "inferred" }] }))).toEqual({ outcome: "allowed", via: "timeout_policy" });
    expect(canReassign({ id: "t1", sideEffecting: true, reassignOnTimeout: true }, ev({ oldAttemptState: "failed_infra", stopConfirmations: [{ kind: "thread_status", status: "failed", confidence: "inferred" }] }))).toEqual(DENIED);
  });
  it("D-4: stopped с подтверждением → allowed (мутант 26)", () => {
    expect(canReassign(WRITER, ev({ oldAttemptState: "stopped", stopConfirmations: [proof("reported")] }))).toEqual({ outcome: "allowed", via: "stop_proven" });
  });
  it("D-4: порядок доказательств — остановка старше изоляции, изоляция старше решения владельца (мутант 30)", () => {
    expect(canReassign(WRITER, ev({ stopConfirmations: [proof("reported")], isolation: ISOLATION, ownerDecision: OWNER }))).toEqual({ outcome: "allowed", via: "stop_proven" });
    expect(canReassign(WRITER, ev({ isolation: ISOLATION, ownerDecision: OWNER }))).toEqual({ outcome: "allowed", via: "isolated_scope" });
  });
  it("(б): у прежней попытки не было environment (oldEnvironmentId=null) — любой новый environment отдельный", () => {
    expect(canReassign(WRITER, ev({ isolation: { ...ISOLATION, oldEnvironmentId: null } }))).toEqual({ outcome: "allowed", via: "isolated_scope" });
  });
});

describe("canReassign: не пишущее исследовательское", () => {
  it("по политике reassign_on_timeout → allowed без доказательств", () => {
    expect(canReassign(READER, ev({ oldAttemptState: "lost" }))).toEqual({ outcome: "allowed", via: "timeout_policy" });
  });
  it("без политики и без доказательств → denied", () => {
    expect(canReassign({ ...READER, reassignOnTimeout: false }, ev({ oldAttemptState: "lost" }))).toEqual(DENIED);
  });
  it("без политики, но остановка подтверждена → allowed", () => {
    expect(canReassign({ ...READER, reassignOnTimeout: false }, ev({ stopConfirmations: [proof("reported")] }))).toEqual({ outcome: "allowed", via: "stop_proven" });
  });
});

function isolatedPair(epoch: number, attempt: number, nextEpoch: number, nextAttempt: number) {
  return canReassign(WRITER, ev({ isolation: {
    oldFence: { epoch, attempt }, newFence: { epoch: nextEpoch, attempt: nextAttempt },
    oldEnvironmentId: "a", environmentId: "b", oldBranch: "main", branch: `imperium/t1/${nextEpoch}.${nextAttempt}`,
  } }));
}

it("T639-01: границы безопасных целых для обеих пар", () => {
  expect(isolatedPair(9, 7, 10, 1)).toEqual({ outcome: "allowed", via: "isolated_scope" });
  expect(isolatedPair(0, 0, 9007199254740991, 0)).toEqual({ outcome: "allowed", via: "isolated_scope" });
});
it.each([-1, 0.5, Infinity, NaN, 1e21, 9007199254740992, 10.5, 1.5])("T639-01: недопустимое число %s", value => {
  expect(isolatedPair(value, 7, 10, 1)).toEqual(DENIED);
  expect(isolatedPair(9, value, 10, 1)).toEqual(DENIED);
  expect(isolatedPair(9, 7, value, 1)).toEqual(DENIED);
  expect(isolatedPair(9, 7, 10, value)).toEqual(DENIED);
});
