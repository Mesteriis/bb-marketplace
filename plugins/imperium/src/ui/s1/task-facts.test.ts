// P4-14, D741, D752: что кнопка шага берёт из `view.task` и `view.diagnostics`. Литералы состояний — из карточки.
import { describe, expect, it } from "vitest";
import { criteriaReason, ownerReadyOf, taskSeen } from "./task-facts.ts";

const TASK = { id: "t1", title: "Выгрузка", phase: "review", rev: 7, projectId: "p1", campaignId: "c1" };
const details = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  task: TASK, assignment: { hostId: "h1" }, criteria: [{ id: "k1", text: "Отчёт есть" }], totals: { criteria: { mandatory: 1 } },
  currentCheck: null, criteriaState: null, checkRun: null, reviewComplete: null, currentAttempt: null, reports: [], ...over,
});
const state = (runNo: number | null, complete: boolean, passed: boolean) => ({ runNo, complete, criteria: [{ criterionId: "k1", version: 1, passed }] });

describe("что кнопка шага знает о задаче", () => {
  it("цель команды, фаза, критерии и назначение — из ответа", () => {
    expect(taskSeen(details())).toStrictEqual({
      target: { id: "t1", rev: 7, projectId: "p1", campaignId: "c1" }, title: "Выгрузка", phase: "review", hasCriteria: true,
      assignment: { hostId: "h1" }, check: "none", reviewConfirmed: null, criteria: null, report: null, attempt: null, runNo: null, claim: null, attemptId: null, stopRefused: false, stopProven: false, threadId: null, withdrawn: false, acceptedUnchecked: false,
    });
    expect(taskSeen(details({ assignment: null, totals: { criteria: { mandatory: 0 } } }))).toMatchObject({ assignment: null, hasCriteria: false });
    expect(taskSeen(details({ assignment: { hostId: null } }))).toMatchObject({ assignment: { hostId: null } });
  });

  it.each([
    ["полный запуск, не пройден", state(1, true, false), "failed", "unsuccessful", "failed"],
    ["полный запуск, пройден", state(1, true, true), "passed", "done", null],
    ["запуска нет", state(null, false, false), "unchecked", "none", "unchecked"],
    ["запуск прерван", state(1, false, true), "unchecked", "unsuccessful", "unchecked"],
  ] as const)("%s", (_name, criteriaState, shown, check, reason) => {
    const seen = taskSeen(details({ criteriaState }))!;
    expect(seen.criteria).toStrictEqual([{ id: "k1", text: "Отчёт есть", state: shown }]);
    expect(seen.check).toBe(check);
    expect(criteriaReason(seen.criteria)).toBe(reason);
  });

  it("из нескольких критериев хватает одного непройденного; непроверенный называется раньше", () => {
    const rows = [{ id: "k1", text: "", state: "passed" }, { id: "k2", text: "", state: "failed" }] as const;
    expect(criteriaReason(rows)).toBe("failed");
    expect(criteriaReason([...rows, { id: "k3", text: "", state: "unchecked" }])).toBe("unchecked");
    expect(criteriaReason([])).toBeNull();
  });

  it("попытка, номер запуска и отчёт исполнителя — из ответа", () => {
    const seen = taskSeen(details({
      currentAttempt: { executionState: "failed_infra" }, criteriaState: state(3, true, true),
      reports: [{ summary: "Сделано", corrupt: false }, { summary: "Прежний", corrupt: false }],
    }))!;
    expect([seen.attempt, seen.runNo, seen.claim]).toStrictEqual(["failed_infra", 3, { summary: "Сделано", corrupt: false }]);
    expect(taskSeen(details({ reports: [{ summary: null, corrupt: true }] }))!.claim).toStrictEqual({ summary: null, corrupt: true });
  });

  it("отчёт прежней попытки — не отчёт исполнителя: он назван отдельно", () => {
    const seen = taskSeen(details({ reports: [{ summary: "Прежний", corrupt: false, previousAttempt: true }] }))!;
    expect([seen.claim, seen.previousClaim]).toStrictEqual([null, { summary: "Прежний", corrupt: false }]);
  });

  // Непрочитанное не выглядит готовым: меньше строк, чем обязательных критериев, либо битая строка — фактов нет.
  it.each([
    ["пустой перечень при одном обязательном", { runNo: 1, complete: true, criteria: [] }],
    ["строка без идентификатора", { runNo: 1, complete: true, criteria: [{ version: 1, passed: true }] }],
    ["строка без итога", { runNo: 1, complete: true, criteria: [{ criterionId: "k1", version: 1 }] }],
    ["строка не объект", { runNo: 1, complete: true, criteria: [{ criterionId: "k1", version: 1, passed: true }, null] }],
  ])("%s — задача не прочитана", (_name, criteriaState) => expect(taskSeen(details({ criteriaState }))).toBeNull());

  it("незавершённый запуск без обязательных критериев пройденным не считается", () => {
    const seen = taskSeen(details({ totals: { criteria: { mandatory: 0 } }, criteriaState: { runNo: 1, complete: false, criteria: [] } }))!;
    expect(seen.check).toBe("unsuccessful");
  });

  it("критерия нет среди строк ответа — состояние всё равно названо", () => {
    expect(taskSeen(details({ criteria: [], criteriaState: state(1, true, true) }))!.criteria).toStrictEqual([{ id: "k1", text: "", state: "passed" }]);
  });

  it("без источника состояний проверку называет действующая проверка задачи, а о критериях не сказано ничего", () => {
    const seen = taskSeen(details({ currentCheck: { evidenceId: "e1" } }))!;
    expect([seen.check, seen.criteria, criteriaReason(seen.criteria)]).toStrictEqual(["done", null, "unconnected"]);
  });

  it("последний запуск: непройденные итоги с командой и причиной; незнакомая форма — отчёта нет", () => {
    const items = [
      { criterionId: "k1", command: "file-check contains REPORT.md", result: "fail", reason: "text_missing" },
      { criterionId: "k2", command: "file-check exists LOG.md", result: "pass", reason: null },
    ];
    expect(taskSeen(details({ checkRun: { runNo: 2, complete: true, items } }))!.report).toStrictEqual({
      runNo: 2, complete: true, items: [{ criterionId: "k1", command: "file-check contains REPORT.md", reason: "text_missing" }],
    });
    for (const checkRun of [null, undefined, "x", { runNo: "2", complete: true, items }, { runNo: 2, complete: true }]) {
      expect(taskSeen(details({ checkRun }))!.report).toBeNull();
    }
  });

  it("подтверждение — только булево поле чтения", () => {
    expect(taskSeen(details({ reviewComplete: true }))!.reviewConfirmed).toBe(true);
    expect(taskSeen(details({ reviewComplete: false }))!.reviewConfirmed).toBe(false);
    for (const reviewComplete of ["true", 1, undefined]) expect(taskSeen(details({ reviewComplete }))!.reviewConfirmed).toBeNull();
  });

  it.each([
    ["не объект", null], ["нет задачи", details({ task: undefined })], ["ревизия строкой", details({ task: { ...TASK, rev: "7" } })],
    ["нет проекта", details({ task: { ...TASK, projectId: "" } })], ["критерии не список", details({ criteria: null })],
    ["нет итогов", details({ totals: {} })], ["назначение не объект", details({ assignment: "a1" })],
    ["состояние без списка", details({ criteriaState: { complete: true } })], ["состояние без признака полноты", details({ criteriaState: { criteria: [] } })],
  ])("незнакомая форма (%s) — фактов нет", (_name, value) => expect(taskSeen(value)).toBeNull());

  it("владелец готов только настроенный и с открытыми операциями", () => {
    const owner = (stateName: string, ownerProofEnabled: unknown) => ({ owner: { state: stateName }, ownerProofEnabled });
    expect(ownerReadyOf(owner("configured", true))).toBe(true);
    for (const value of [owner("configured", false), owner("configured", null), owner("unconfigured", true), owner("no_active_credential", true), {}, null, { ownerProofEnabled: true }]) {
      expect(ownerReadyOf(value)).toBe(false);
    }
  });
});

describe("приёмка без автоматической проверки (D1184)", () => {
  const unchecked = (acceptance: unknown) => taskSeen(details({ acceptance }))!.acceptedUnchecked;
  it("признак — у последней записи приёмки; без записи и без признака — нет", () => {
    expect(unchecked([{ result: "pass", withoutCheck: true }])).toBe(true);
    expect([unchecked([{ result: "pass", withoutCheck: false }, { result: "pass", withoutCheck: true }]), unchecked([]), unchecked(undefined)]).toStrictEqual([false, false, false]);
  });
});
