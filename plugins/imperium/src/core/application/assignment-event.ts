import { appendEvent } from "../storage/journal.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import type { CommandEnvelope } from "./envelope.ts";
import type { AssignmentEvent } from "./registry.ts";

export function recordAssignmentEvent(tx: Tx, source: { envelope: CommandEnvelope; at: number; nodeId: string; id: string }, event: AssignmentEvent): void {
  const { envelope, at, nodeId, id } = source;
  appendEvent(tx, {
    id, originNodeId: nodeId, sourceTs: at, receivedTs: at, confidence: "observed",
    actor: { ...envelope.actor }, action: "task.assign", result: "ok", correlationId: envelope.correlation_id,
    entityRefs: event.entityRefs, payload: event.payload,
  });
}
