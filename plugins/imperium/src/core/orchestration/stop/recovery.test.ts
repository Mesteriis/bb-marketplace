// P3D-05b, долги D322 (а, б): проход перед выдачей разбирает только незакрытые требования, а не всю историю остановок;
// сбой разбора — выдач 0; поздняя смена привязки снова открывает доказанное требование.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, type Kit } from "../../../../tests/support/ops-kit.ts";
import { appendEvent } from "../../storage/journal.ts";
import { createOutboxRepository } from "../../storage/outbox.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { sweepStops } from "./cancel.ts";
import { requestStop, settleStop } from "./request-stop.ts";

/** Причина, когда остановку ставит не команда (D810). */
const CAUSE = { kind: "internal", step: "recovery" } as const;

let k: Kit;
let seq: number;
const deps = { nodeId: "node-2", clock: { now: () => 10_000 }, newId: () => `stop-${++seq}` };

beforeEach(() => {
  k = createOpsKit();
  seq = 0;
  k.seedCampaign("c1");
});
afterEach(() => k.close());

const run = <T>(fn: (tx: Tx) => T): T => {
  const r = k.uow.run(fn);
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
};
/** Задача с попыткой в треде `th-<n>`. */
function task(n: number) {
  k.seedTask(`t${n}`, { phase: "work" });
  k.seedAttempt(`t${n}`, `a${n}`, "running", { assignment: `as${n}` });
  k.st.port.run("UPDATE execution_attempt SET thread_node_id = 'node-2', thread_id = ? WHERE id = ?", [`th-${n}`, `a${n}`]);
}
/** Остановка запрошена, выдана и подтверждена ответом хоста. */
function stopped(n: number) {
  run((tx) => requestStop(tx, deps, `a${n}`, CAUSE));
  confirmed(n);
}
/** Ждущая остановка попытки `a<n>` выдана и подтверждена. */
function confirmed(n: number) {
  const repo = createOutboxRepository(k.uow);
  const claimed = repo.claim(20_000, 1);
  if (!claimed.ok || !claimed.value[0]) throw new Error("claim");
  const row = claimed.value[0];
  run((tx) => {
    appendEvent(tx, {
      id: `proof-${n}`, originNodeId: "node-2", sourceTs: 1, receivedTs: 1, confidence: "observed", actor: { kind: "system", id: "test" },
      action: "thread_status", correlationId: row.id, entityRefs: [{ type: "execution_attempt", id: `a${n}`, rev: 1 }], result: "confirmed",
      payload: { assignment_id: `as${n}`, attempt_id: `a${n}`, epoch: 0, fence_attempt: 1, fence_epoch: 4, node_id: "node-2", status: "idle", task_id: `t${n}`, thread_id: `th-${n}` },
    });
    tx.run("UPDATE execution_attempt SET execution_state = 'stopped' WHERE id = ?", [`a${n}`]);
    tx.run("UPDATE outbox SET state = 'done' WHERE id = ?", [row.id]);
  });
}
/** Сколько попыток проход взял в разбор. */
function examined(): string[] {
  const seen: string[] = [];
  run((tx) => {
    const spy: Tx = {
      ...tx,
      get: <T>(sql: string, params: Parameters<Tx["get"]>[1] = []) => {
        if (sql.includes("AS attempt_id,a.assignment_id")) seen.push(String((params as readonly unknown[])[0]));
        return tx.get<T>(sql, params);
      },
      all: tx.all.bind(tx),
      run: tx.run.bind(tx),
      updateByRev: tx.updateByRev.bind(tx),
    };
    sweepStops(spy, deps);
  });
  return [...new Set(seen)];
}

describe("D322: разбор только незакрытых требований", () => {
  it("800 закрытых и одно открытое → читается одно", () => {
    k.st.port.transaction(() => {
      for (let n = 1; n <= 800; n += 1) {
        task(n);
        stopped(n);
      }
    });
    task(801);
    run((tx) => requestStop(tx, deps, "a801", CAUSE));
    expect(examined()).toEqual(["a801"]);
  }, 60_000);

  it("завершённая попытка с неснятой выдачей разбирается один раз: выдача отменена", () => {
    task(1);
    run((tx) => requestStop(tx, deps, "a1", CAUSE));
    k.st.port.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'a1'");
    run((tx) => sweepStops(tx, deps));
    expect(k.rows("SELECT state, last_error FROM outbox")).toEqual([{ state: "cancelled", last_error: "stop_binding_stale" }]);
    expect(examined()).toEqual([]);
  });

  it("доказанная остановка закрыта, смена треда открывает её снова", () => {
    task(1);
    stopped(1);
    expect(examined()).toEqual([]);
    k.st.port.run("UPDATE execution_attempt SET thread_id = 'th-other' WHERE id = 'a1'");
    expect(examined()).toEqual(["a1"]);
  });

  it("развёрнутый родитель отмены разбирается, пока остановка не доказана, после — нет", () => {
    task(1);
    expect(k.execute("task.cancel", { scope: { task: "t1" } }).status).toBe("accepted_pending");
    run((tx) => sweepStops(tx, deps));
    expect(k.rows("SELECT state FROM outbox WHERE kind = 'request_stop'")).toEqual([{ state: "cancelled" }]);
    expect(examined()).toEqual(["a1"]);
    confirmed(1);
    expect(examined()).toEqual([]);
  });

  it("ждущая выдача с ключом не текстом разбор не роняет и не трогается", () => {
    task(1);
    run((tx) => requestStop(tx, deps, "a1", CAUSE));
    k.st.port.run("UPDATE outbox SET dedupe_key = CAST(dedupe_key AS BLOB)");
    k.st.port.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'a1'");
    run((tx) => sweepStops(tx, deps));
    expect(k.rows("SELECT state, attempts FROM outbox")).toEqual([{ state: "pending", attempts: 0 }]);
  });

  it("ответ settleStop на чужую строку не подтверждает", () => {
    task(1);
    run((tx) => requestStop(tx, deps, "a1", CAUSE));
    const row = { id: "ghost", kind: "thread.stop", attempts: 1, dedupeKey: "attempt.stop:x", payload: { threadId: "th-1" } };
    expect(run((tx) => settleStop(tx, deps, row as never, { status: "done", value: { status: "idle" } })).outcome).toBe("unconfirmed");
  });
});
