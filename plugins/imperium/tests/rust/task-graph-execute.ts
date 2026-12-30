import type { DependencyEdge, RustCorePort } from "../../src/core/domain/dependencies.ts";
import { findCommand, recordCommand } from "../../src/core/storage/command-log.ts";
import { appendEvent } from "../../src/core/storage/journal.ts";
import { createUnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import type { SqlPort } from "../../src/core/storage/sql-port.ts";
import * as graph from "../../src/core/application/rust-task-graph.ts";

export function execute(core: RustCorePort, port: SqlPort, commandId: string, edges: DependencyEdge[], expectedRev?: string) {
  const unit = createUnitOfWork(port, () => null);
  const actor = { kind: "user", id: "user" };
  const name = "decomposition.accept";
  const envelope = { commandId, name, actor, issuedAt: 1 };
  let replay = false;
  const result = graph.runGraphCommand(unit, tx => {
    const previous = findCommand(tx, commandId);
    if (previous) {
      replay = true;
      return previous.outcome as ReturnType<typeof graph.recordTaskDependencies>;
    }
    tx.run("UPDATE task SET rev=rev+1 WHERE id='A'");
    const outcome = graph.recordTaskDependencies(tx, { campaignId: "c", edges, expectedRev }, { core, now: 1, createdBy: "user" });
    if (!outcome.ok) return outcome;
    appendEvent(tx, {
      id: commandId, originNodeId: "node", sourceTs: 1, receivedTs: 1, confidence: "observed",
      actor, action: name, commandId, correlationId: commandId, entityRefs: [], result: "ok",
    });
    recordCommand(tx, envelope, outcome);
    return outcome;
  });
  if (!replay && !result.ok && result.error.code === "dependency_cycle") {
    const saved = unit.run(tx => recordCommand(tx, envelope, result));
    if (!saved.ok) throw new Error(saved.error.code);
  }
  return result;
}
