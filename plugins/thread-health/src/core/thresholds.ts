export interface Thresholds {
  heavyWarnBytes: number;
  heavyCriticalBytes: number;
  dropsWarn: number;
  failedTurnsCritical: number;
  contextWarnPct: number;
  contextCriticalPct: number;
  compactionRecentTurns: number;
  slowStartMs: number;
  slowStartTurns: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  heavyWarnBytes: 8_000_000,
  heavyCriticalBytes: 32_000_000,
  dropsWarn: 3,
  failedTurnsCritical: 2,
  contextWarnPct: 85,
  contextCriticalPct: 95,
  compactionRecentTurns: 5,
  slowStartMs: 45_000,
  slowStartTurns: 2,
};
