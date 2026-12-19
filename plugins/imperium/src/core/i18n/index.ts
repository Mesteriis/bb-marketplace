// Public port of src/core/i18n (C-I18-1 v1): the closed key list and the machine ids behind the labels.
export { AREAS, ALL_KEYS, mergeKeyAreas, type I18nKey } from "./keys.ts";
export {
  AVAILABILITIES, BLOCK_REASONS, EVENT_CONFIDENCES, EVIDENCE_LEVELS, EVIDENCE_RESULTS, EXECUTION_STATES, PHASES, SUMMARY_LABELS,
  type Availability, type BlockReason, type EventConfidence, type EvidenceLevel, type EvidenceResult, type ExecutionState, type Phase, type SummaryLabel,
} from "./keys/status.ts";
