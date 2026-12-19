// Публичный порт модуля domain (C-DOM-1, версия 1). Перечислен явно: новое имя — осознанное решение.
export type { DomainError, DomainErrorCode, Result } from "./errors.ts";
export {
  ASSIGNMENT_STATES, BLOCK_REASONS, BLOCK_REASONS_BY_AVAILABILITY, EVENT_CONFIDENCE, EVIDENCE_LEVELS,
  EVIDENCE_RESULTS, EXECUTION_STATES, HANDOFF_STATES, LIVE_ASSIGNMENT_STATES, TASK_AVAILABILITY, TASK_PHASES,
  isSuccess, legacyExecutionState,
} from "./vocab.ts";
export type {
  AssignmentState, BlockReason, EventConfidence, EvidenceLevel, EvidenceResult, ExecutionState, HandoffState,
  TaskAvailability, TaskPhase,
} from "./vocab.ts";
export { encodeUlid, encodeUuidV7, isUlid, isUuidV7 } from "./ids.ts";
export { BBRefSchema, bbRefEquals, makeBBRef } from "./bbref.ts";
export type { BBRef } from "./bbref.ts";
export { TASK_TRANSITIONS, TaskDependencySchema, TaskSchema, transitionTask } from "./task-machine.ts";
export type { Task, TaskDependency } from "./task-machine.ts";
export { ATTEMPT_TRANSITIONS, ExecutionAttemptSchema, transitionAttempt } from "./attempt-machine.ts";
export type { ExecutionAttempt } from "./attempt-machine.ts";
export { ASSIGNMENT_TRANSITIONS, AssignmentSchema, transitionAssignment } from "./assignment-machine.ts";
export type { Assignment } from "./assignment-machine.ts";
export { HANDOFF_TRANSITIONS, HandoffSchema, transitionHandoff } from "./handoff-machine.ts";
export type { Handoff } from "./handoff-machine.ts";
export { validateDependencyEdge } from "./dependencies.ts";
export type { DependencyEdge } from "./dependencies.ts";
export {
  canAccept, canReassignSideEffecting, checkSingleOwner, compareFence, validateTaskAvailability,
} from "./invariants.ts";
export type { Fence, Identity, ReassignFacts } from "./invariants.ts";
