import type { RequirementRow, RunRequirements } from "../../src/core/quality/requirement-proof.ts";

const H = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const S = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const revision = { taskId: "analyst", round: 1, head: "cccccccccccccccccccccccccccccccccccccccc", path: "docs/requirements.md", fileHash: "d".repeat(64) };
const r1 = {
  id: "R1", title: "Поиск находит запись после сохранения", check: "Сохранить запись и найти её.", expected: "Одна запись.",
  cardIds: ["work-a", "work-b"], focusCardId: null,
};
const r2 = {
  id: "R2", title: "Фильтр переживает перезапуск", check: "Выбрать фильтр и перезапустить.", expected: "Фильтр сохранён.",
  cardIds: ["work-b"], focusCardId: null,
};
const rows: readonly RequirementRow[] = [
  {
    ...r1, state: "fulfilled", reason: "command_passed", observation: "После сохранения найдена одна запись.", evidence: [
      { kind: "command", proofKey: "card-a-1", taskId: "work-a", round: 1, step: 0, checkRunId: "check-a", criterionId: "command-1", sha: H },
      { kind: "verdict", proofKey: "verdict-b-2", verifyTaskId: "verify-b", attemptId: "attempt-b", threadRef: { nodeId: "node-1", threadId: "thread-b" }, sha: H },
      { kind: "whole_check", proofKey: "whole-h-1", checkRunId: "whole-h", criterionId: "command-1", sha: H,
        command: "npm test -- search.test.ts", exitCode: 0, timedOut: false },
    ],
  },
  { ...r2, state: "failed", reason: "negative_verdict", observation: "После перезапуска фильтр сброшен.", evidence: [
    { kind: "verdict", proofKey: "verdict-filter", verifyTaskId: "verify-filter", attemptId: "attempt-filter",
      threadRef: { nodeId: "node-1", threadId: "thread-filter" }, sha: H },
  ] },
  { id: "R3", title: "Экспорт с телефона", check: "Открыть экспорт на телефоне.", expected: "Файл доступен.",
    state: "unchecked", reason: "proof_missing", observation: "Устройство недоступно.", cardIds: ["work-c"], focusCardId: null, evidence: [] },
];

/** Фиксированные примеры поля view.run для разработки экрана. */
export const RUN_REQUIREMENTS_EXAMPLES = [
  { requirements: {
    status: "available", mode: "live", revision, checkedHead: null, resultHead: null,
    counts: { fulfilled: 0, unchecked: 2, failed: 0 },
    rows: [
      { ...r1, state: "unchecked", reason: "work_pending", observation: null, focusCardId: "work-a", evidence: [] },
      { ...r2, state: "unchecked", reason: "waiting_owner", observation: null, focusCardId: "work-b", evidence: [] },
    ],
  } },
  { requirements: { status: "available", mode: "snapshot", revision, checkedHead: H, resultHead: S,
    counts: { fulfilled: 1, unchecked: 1, failed: 1 }, rows } },
  { requirements: { status: "legacy" } },
] as const satisfies readonly { readonly requirements: RunRequirements }[];
