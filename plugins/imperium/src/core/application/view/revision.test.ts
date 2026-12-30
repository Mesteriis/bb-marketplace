import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, OPEN_LAYERS, OWNER, type Kit } from "../../../../tests/support/ops-kit.ts";
import { appendEvent } from "../../storage/journal.ts";
import { createEstimateOperations } from "../forecast/estimate-ops.ts";
import { authorizeWithGuard, registerCatalogOperations } from "../ops/register.ts";
import { createSnapshotLoader } from "../ops/snapshot.ts";
import { createPermissionGuard } from "../permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { createOperationRegistry } from "../registry.ts";
import { READ_OPERATIONS, readRevision } from "./revision.ts";

let k: Kit;
beforeEach(() => {
  k = createOpsKit();
  k.seedCampaign("c1");
  k.seedTask("T-0001");
});
afterEach(() => k.close());

const rows = () => [k.row<{ n: number }>("SELECT COUNT(*) AS n FROM event")!.n, k.row<{ n: number }>("SELECT COUNT(*) AS n FROM command_log")!.n];
const lastSeq = () => k.row<{ seq: number }>("SELECT seq FROM event ORDER BY seq DESC LIMIT 1")!.seq;
const revision = () => readRevision(k.st.port);
const write = (title: string) => k.execute("task.update", { scope: { task: "T-0001" }, payload: { title }, actor: OWNER });
const reads = () => [
  k.execute("view.search", { scope: { project: "p1" }, payload: { query: "T" }, actor: OWNER }),
  k.execute("view.filter", { scope: { project: "p1" }, payload: {}, actor: OWNER }),
  k.execute("view.history", { scope: { task: "T-0001" }, payload: {}, actor: OWNER }),
];

/** A second application over the same journal with the estimate operations of P3B-07. */
function estimates() {
  const permissions = createPermissionGuard({
    loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }) }),
    ownerConfigured: () => true, ownerProofEnabled: true,
  });
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createEstimateOperations({
    originNodeId: "node-1", authorize: authorizeWithGuard(permissions.forExecute),
  }));
  let n = 0;
  const app = k.application({
    uow: k.uow, registry, guard: permissions.forExecute, originNodeId: "node-1", now: () => 5, reportPersistFailure: () => undefined,
    newId: () => `01930000-0000-7000-8009-${String(++n).padStart(12, "0")}`,
  });
  let command = 0;
  return (name: string, payload: unknown, expected: { expected_rev?: number } = {}) => app.execute(
    { command_id: `01930000-0000-7000-9009-${String(++command).padStart(12, "0")}`, name, scope: { task: "T-0001" }, payload, issued_at: 1, correlation_id: "corr", ...expected },
    OWNER,
  );
}
const BODY = { plan_rev: 0, min_s: 60, likely_s: 120, max_s: 300, hard_bounds: false };

describe("view.revision: seq последнего события-изменения", () => {
  it("список чтений вычислен из каталога и классов прав", () => {
    expect([...READ_OPERATIONS].sort()).toEqual(["task.estimate.get", "view.filter", "view.history", "view.search"]);
  });
  it("пустой журнал — {rev: 0}", () => {
    expect(revision()).toEqual({ rev: 0 });
  });
  it("журнал из одних чтений — {rev: 0}", () => {
    expect(reads().map((r) => r.status)).toEqual(["ok", "ok", "ok"]);
    expect(rows()).toEqual([3, 3]);
    expect(revision()).toEqual({ rev: 0 });
  });
  it("запись меняет ревизию на свой seq, чтения после неё — нет", () => {
    expect(write("раз").status).toBe("ok");
    expect(revision()).toEqual({ rev: 1 });
    reads();
    expect([lastSeq(), revision()]).toEqual([4, { rev: 1 }]);
    expect(write("два").status).toBe("ok");
    expect(revision()).toEqual({ rev: 5 });
  });
  it("оценка задачи: запись поднимает ревизию до события task.estimated, чтение task.estimate.get — нет", () => {
    const run = estimates();
    expect(run("task.estimate.set", BODY, { expected_rev: 0 }).status).toBe("ok");
    const after = lastSeq();
    expect(revision()).toEqual({ rev: after });
    expect(run("task.estimate.get", {}).status).toBe("ok");
    expect([lastSeq(), revision()]).toEqual([after + 1, { rev: after }]);
  });
  it("событие без команды — изменение, даже с именем операции чтения", () => {
    k.uow.run((tx) => appendEvent(tx, {
      id: "01930000-0000-7000-800a-000000000001", originNodeId: "node-1", sourceTs: 1, receivedTs: 1, confidence: "observed",
      actor: { kind: "system", id: "orchestration" }, action: "view.search", correlationId: "c", entityRefs: [], result: "ok",
    }));
    expect(revision()).toEqual({ rev: 1 });
  });
  it("чтение ревизии не пишет ни в журнал, ни в command_log", () => {
    write("раз");
    const before = rows();
    revision();
    expect(rows()).toEqual(before);
    expect(before).toEqual([1, 1]);
  });
});
