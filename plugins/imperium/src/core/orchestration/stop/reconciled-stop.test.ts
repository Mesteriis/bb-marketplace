// P3D-03f (D858): подтверждение остановки сверкой — границы; сквозной путь — `tests/sim/stop-wiring.test.ts`.
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../../tests/support/dispatch-harness.ts";
import { readDispatch, recordDispatchEvent } from "../dispatch/registry.ts";
import { current } from "./address.ts";
import { reconciledStop } from "./delivery.ts";
import { confirmGone } from "./request-stop.ts";

let h: Harness;
afterEach(() => h.close());

const EXECUTION = { attempt_id: "at1", assignment_id: "as1", epoch: 3, fence_epoch: 3, fence_attempt: 1 };
const seed = (state: string) => {
  h = createHarness();
  h.st.port.run("UPDATE execution_attempt SET execution_state = ?, thread_node_id = 'n1', thread_id = 'th1' WHERE id = 'at1'", [state]);
};
const confirm = (execution = EXECUTION) => {
  const done = h.uow.run((tx) => confirmGone(tx, h.deps, execution, "deleted", "cr1"));
  if (!done.ok) throw new Error(done.error.code);
  return done.value;
};
const proofs = () => h.sql("SELECT confidence, correlation_id, json_extract(payload_json,'$.status') AS status FROM event WHERE action = 'thread_status'");
const proven = () => h.uow.read((rd) => reconciledStop(rd as never, current(rd as never, "at1")!));
const rebound = () => h.uow.run((tx) => recordDispatchEvent(tx, h.deps, readDispatch(tx, "d1")!, 2, { action: "dispatch.bound", result: "ok", confidence: "observed", threads: [{ nodeId: "n1", threadId: "th1" }] }));

describe("confirmGone", () => {
  it("stop_requested: попытка stopped, одно подтверждение с корреляцией выдачи, когда строки остановки нет", () => {
    seed("stop_requested");
    expect(confirm()).toBe(true);
    expect(h.one("SELECT execution_state FROM execution_attempt")).toEqual({ execution_state: "stopped" });
    expect(proofs()).toEqual([{ confidence: "reconciled", correlation_id: "cr1", status: "deleted" }]);
  });
  it.each(["assignment_id", "epoch", "fence_epoch", "fence_attempt"] as const)("чужая привязка (%s) → записей 0", (field) => {
    seed("stop_requested");
    expect(confirm({ ...EXECUTION, [field]: field === "assignment_id" ? "as9" : 9 })).toBe(false);
    expect([proofs(), h.one("SELECT execution_state FROM execution_attempt")]).toEqual([[], { execution_state: "stop_requested" }]);
  });
  it.each(["running", "lost", "stopped"])("остановку эту попытку (%s) не просили → записей 0", (state) => {
    seed(state);
    expect(confirm()).toBe(false);
    expect(proofs()).toEqual([]);
  });
});

describe("reconciledStop", () => {
  it("нет подтверждения → нет; есть → да; новое избрание того же треда позже открывает требование снова", () => {
    seed("stop_requested");
    expect(proven()).toBe(false);
    confirm();
    expect(proven()).toBe(true);
    expect(rebound().ok).toBe(true);
    expect(proven()).toBe(false);
  });
  it("ответ хоста (observed) доказывает только со своей строкой, не здесь", () => {
    seed("stop_requested");
    confirm();
    h.st.port.run("DROP TRIGGER IF EXISTS event_no_update");
    h.st.port.run("UPDATE event SET confidence = 'observed' WHERE action = 'thread_status'");
    expect(proven()).toBe(false);
  });
});
