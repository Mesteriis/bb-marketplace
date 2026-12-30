import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as acceptance from "./decide-acceptance.ts";
import { createHarness, type Harness } from "../../../../tests/support/dispatch-harness.ts";
import type { OwnerBinding, OwnerConfirmation, OwnerVerifier } from "../../ports/owner-verifier.ts";
import { acceptResult, type AcceptDeps, type ResultEnvelope } from "./accept-result.ts";

let h: Harness;
const result: ResultEnvelope = {
  attempt_id: "at1", assignment_id: "as1", epoch: 3, fence_epoch: 3, fence_attempt: 1, outcome: "finished", correlation_id: "cr1",
};
const apply = (deps: AcceptDeps, input = result) => h.uow.run(tx => acceptResult(tx, deps, input));
const snapshot = () => ({
  tasks: h.sql("SELECT * FROM task"), attempts: h.sql("SELECT * FROM execution_attempt"), events: h.sql("SELECT * FROM event"),
});

beforeEach(() => {
  h = createHarness({ sideEffecting: true });
  h.st.port.run("UPDATE execution_attempt SET execution_state='running' WHERE id='at1'");
});
afterEach(() => h.close());

function confirmed() {
  const ownerConfirmation = {} as OwnerConfirmation;
  const calls: OwnerBinding[] = [];
  const ownerVerifier: OwnerVerifier = {
    consume(token, binding) {
      calls.push(binding);
      return token === ownerConfirmation && calls.length === 1;
    },
  };
  return { deps: { ...h.deps, mode: "accept_result" as const, ownerConfirmation, ownerVerifier }, calls };
}

it("T856: одно подтверждение до приёма и проверка даже перед duplicate", () => {
  const { deps, calls } = confirmed();
  expect(apply(deps)).toEqual({ ok: true, value: { outcome: "accepted" } });
  expect(calls).toEqual([{ taskId: "t1", attemptId: "at1", action: "accept_result" }]);
  const before = snapshot();
  expect(() => apply(deps)).toThrow("owner_not_verified");
  expect(snapshot()).toEqual(before);
  expect(apply(h.deps)).toEqual({ ok: true, value: { outcome: "duplicate" } });
});

it.each(["port", "token", "literal", "attempt", "task"])("T856: отказ до любой записи, %s", kind => {
  const { deps } = confirmed();
  const invalid = {
    ...deps, ownerVerifier: kind === "port" ? undefined : deps.ownerVerifier,
    ownerConfirmation: kind === "token" ? undefined : kind === "literal" ? {} : deps.ownerConfirmation,
  };
  if (kind === "task") h.st.port.run("UPDATE execution_attempt SET task_id='missing' WHERE id='at1'");
  const input = kind === "attempt" ? { ...result, attempt_id: "missing" } : result;
  const before = snapshot();
  expect(() => apply(invalid as unknown as AcceptDeps, input)).toThrow("owner_not_verified");
  expect(snapshot()).toEqual(before);
});

it.each([["fence", "stale_fence"], ["pause", "task_paused"]])("T856: подтверждение не обходит шлюз, %s", (kind, reason) => {
  if (kind === "pause") h.st.port.run("UPDATE task SET availability='paused',block_reason='paused_by_owner',rev=rev+1 WHERE id='t1'");
  const before = snapshot();
  const { deps, calls } = confirmed();
  const input = kind === "fence" ? { ...result, fence_epoch: 2 } : result;
  expect(apply(deps, input)).toEqual({ ok: true, value: { outcome: "late", reason } });
  expect(calls).toEqual([{ taskId: "t1", attemptId: "at1", action: "accept_result" }]);
  expect(snapshot().tasks).toEqual(before.tasks);
  expect(snapshot().attempts).toEqual(before.attempts);
  expect(h.sql("SELECT action,result FROM event WHERE action LIKE 'fencing.%'")).toEqual([{ action: "fencing.result_late", result: reason }]);
});

it("D181: обычный результат при паузе остаётся историей", () => {
  h.st.port.run("UPDATE task SET availability='paused',block_reason='paused_by_owner',rev=rev+1 WHERE id='t1'");
  const before = snapshot();
  expect(apply(h.deps)).toEqual({ ok: true, value: { outcome: "late", reason: "task_paused" } });
  expect(snapshot().tasks).toEqual(before.tasks);
  expect(snapshot().attempts).toEqual(before.attempts);
  expect(h.sql("SELECT action,result FROM event WHERE action LIKE 'fencing.%'")).toEqual([{ action: "fencing.result_late", result: "task_paused" }]);
});

it.each([true, false])("T870-01: старый fence, до consume нет решения и записи, подтверждение %s", valid => {
  const decision = vi.spyOn(acceptance, "decideAcceptance");
  const { deps } = confirmed();
  const stale = { ...result, fence_epoch: 2 };
  try {
    expect(h.uow.run(tx => {
      const run = vi.spyOn(tx, "run");
      const update = vi.spyOn(tx, "updateByRev");
      const consume = vi.fn(() => {
        expect(decision).not.toHaveBeenCalled();
        expect(run).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
        return valid;
      });
      const invoke = () => acceptResult(tx, { ...deps, ownerVerifier: { consume } }, stale);
      if (valid) {
        expect(invoke()).toEqual({ outcome: "late", reason: "stale_fence" });
        expect(decision).toHaveBeenCalledOnce();
        expect(run).toHaveBeenCalled();
      } else {
        expect(invoke).toThrow("owner_not_verified");
        expect(decision).not.toHaveBeenCalled();
        expect(run).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
      }
      expect(consume).toHaveBeenCalledOnce();
    }).ok).toBe(true);
  } finally {
    decision.mockRestore();
  }
});
