import type { TransferState } from "../../src/core/transfer-ports.ts";
import type { AttachmentWeight, Diagnosis, Sign } from "../../src/core/types.ts";

export const heavyCritical: Sign = {
  id: "heavy-history",
  severity: "critical",
  value: 59_600_000,
  warnAt: 8_000_000,
  criticalAt: 32_000_000,
  text: "Каждый запрос несёт 59,6 МБ вложений",
};
export const dropsWarn: Sign = {
  id: "stream-drops",
  severity: "warn",
  value: 10,
  warnAt: 3,
  criticalAt: 2,
  text: "10 обрывов потока за последние ходы",
};
export const contextOk: Sign = {
  id: "context-limit",
  severity: "ok",
  value: 40,
  warnAt: 85,
  criticalAt: 95,
  text: "Контекст заполнен на 40%",
};
export const slowOk: Sign = {
  id: "slow-start",
  severity: "ok",
  value: 83_000,
  warnAt: 45_000,
  criticalAt: null,
  text: "Задержка старта ответа: 83 с",
};

export const incident: Diagnosis = {
  status: "overloaded",
  showBanner: true,
  signs: [heavyCritical, dropsWarn, contextOk, slowOk],
};

export const healthy: Diagnosis = {
  status: "healthy",
  showBanner: false,
  signs: [
    { ...heavyCritical, severity: "ok", value: 1_000_000, text: "Вложения в истории: 1 МБ" },
    { ...dropsWarn, severity: "ok", value: 0, text: "Обрывов потока за последние ходы: 0" },
    contextOk,
    slowOk,
  ],
};

export const attachments: AttachmentWeight = {
  totalBytes: 59_600_000,
  audio: { count: 266, bytes: 59_600_000 },
  image: { count: 3, bytes: 0 },
  other: { count: 0, bytes: 0 },
};

export function transfer(overrides: Partial<TransferState> = {}): TransferState {
  return {
    threadId: "thr_a",
    step: "waiting-copy",
    route: "old-agent",
    newThreadId: "thr_b",
    handoffPath: null,
    digestPath: null,
    blockedBy: [],
    error: null,
    startedAt: 1,
    copyDeadlineAt: null,
    ...overrides,
  };
}
