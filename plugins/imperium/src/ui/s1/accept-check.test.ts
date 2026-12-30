// T1565: сверка перед приёмкой видит смену попытки и отчёта прежней попытки (мутация в `shownOf`).
import { describe, expect, it } from "vitest";
import { shownOf } from "./accept-check.ts";
import { taskSeen } from "./task-facts.ts";

const seen = (attemptId: string, reports: readonly object[]) => shownOf(taskSeen({
  task: { id: "t1", title: "Выгрузка", phase: "review", rev: 7, projectId: "p1", campaignId: "c1" }, assignment: { hostId: "h1" },
  criteria: [], totals: { criteria: { mandatory: 0 } }, currentCheck: null, criteriaState: null, checkRun: null, reviewComplete: null,
  currentAttempt: { attemptId, executionState: "running" }, reports,
})!);
const previous = (summary: string) => [{ summary, corrupt: false, previousAttempt: true }];

describe("что сравнивается перед приёмкой", () => {
  it("другая попытка при том же отчёте — показано другое", () => {
    expect(seen("a1", [])).not.toBe(seen("a2", []));
  });

  it("другой отчёт прежней попытки — показано другое", () => {
    expect(seen("a1", previous("Старый"))).not.toBe(seen("a1", previous("Ещё старее")));
  });

  it("то же самое — то же", () => {
    expect(seen("a1", previous("Старый"))).toBe(seen("a1", previous("Старый")));
  });
});
