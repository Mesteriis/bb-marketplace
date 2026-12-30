export const ORCHESTRATION_KEYS = [
  "orchestration.stop.confirmed",
  "orchestration.stop.stopping",
  "orchestration.stop.unconfirmed",
  "orchestration.revocation_unconfirmed",
  "orchestration.thread_gone.archived",
  "orchestration.thread_gone.deleted",
  "orchestration.thread_gone.not_found",
  "orchestration.thread_gone.stopped_outside",
  "orchestration.reconcile_stuck",
] as const;
export type OrchestrationKey = typeof ORCHESTRATION_KEYS[number];
