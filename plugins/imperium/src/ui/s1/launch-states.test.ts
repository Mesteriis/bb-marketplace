// P4-14: что шапка говорит о состоянии запуска по разделам `start` и `hold` диагностики (форма согласована с P3C-06).
import { describe, expect, it } from "vitest";
import { launchNotes } from "./launch-states.ts";

const START = {
  outcome: "ready", reason: null, journal: "ok", reconciled: true, mode: "normal", modeReason: null, storageSafeMode: null, bootId: "b1",
};
const HOLD = { held: false, pending: 0, unknown: 0, heldIds: [], heldHash: "h0", heldCount: 0 };
const notes = (start: Record<string, unknown> = {}, hold: Record<string, unknown> = {}) =>
  launchNotes({ start: { ...START, ...start }, hold: { ...HOLD, ...hold } });

describe("состояния запуска", () => {
  it("всё в порядке — говорить нечего", () => {
    expect(notes()).toEqual([]);
  });
  it.each([
    ["сверка не прошла: режим «safe» — её следствие", { reconciled: false, mode: "safe", modeReason: "blocked.capability_unknown" }, [{ key: "s1.state.reconcile" }]],
    ["журнал", { journal: "down" }, [{ key: "s1.state.journal" }]],
    ["хранилище в безопасном режиме", { storageSafeMode: "backup_required" }, [{ key: "s1.state.safe" }]],
    ["исход safe_mode", { outcome: "safe_mode", reason: "schema_too_new" }, [{ key: "s1.state.safe" }]],
    ["карантин", { outcome: "quarantined", reason: "identity_missing" }, [{ key: "s1.state.safe" }]],
    ["режим safe после сверки — с причиной", { mode: "safe", modeReason: "blocked.storage_missing" }, [{ key: "s1.state.safe", reason: "blocked.storage_missing" }]],
    ["только чтение", { mode: "read_only", modeReason: "blocked.threads_read_missing" }, [{ key: "s1.state.readOnly", reason: "blocked.threads_read_missing" }]],
    ["не сверено и только чтение — оба", { reconciled: false, mode: "read_only", modeReason: "blocked.threads_read_missing" }, [{ key: "s1.state.reconcile" }, { key: "s1.state.readOnly", reason: "blocked.threads_read_missing" }]],
    ["старт не завершён", { outcome: "failed", step: "migrate", reconciled: false, journal: null }, [{ key: "s1.state.failed", params: { step: "migrate" } }]],
    ["идёт запуск", { outcome: "starting", reconciled: false, journal: null, mode: null }, [{ key: "s1.state.starting" }]],
  ])("%s", (_name, start, expected) => {
    expect(notes(start)).toEqual(expected);
  });
  it.each([
    [{ held: true, heldCount: 3 }, [{ key: "s1.state.held", params: { count: 3 } }]],
    [{ held: true, heldCount: 0 }, [{ key: "s1.state.held", params: { count: 0 } }]],
    [{ held: false, heldCount: 2 }, [{ key: "s1.state.held", params: { count: 2 } }]],
    [{ held: false, heldCount: 0 }, []],
  ])("удержание %j", (hold, expected) => {
    expect(notes({}, hold)).toEqual(expected);
  });
  it.each([
    ["ответа нет", undefined],
    ["не объект", "x"],
    ["разделы не подключены", { start: null, hold: null }],
  ])("%s — источник не подключён", (_name, diagnostics) => {
    expect(launchNotes(diagnostics)).toEqual([{ key: "s1.state.unconnected" }]);
  });
  it.each([
    ["start не той формы", { start: "ready", hold: HOLD }],
    ["исход вне перечня", { start: { ...START, outcome: "fine" }, hold: HOLD }],
    ["reconciled не логический", { start: { ...START, reconciled: "yes" }, hold: HOLD }],
    ["число удержанных не число", { start: START, hold: { ...HOLD, heldCount: "3" } }],
    ["журнал вне перечня", { start: { ...START, journal: "later" }, hold: HOLD }],
    ["режим вне перечня", { start: { ...START, mode: "later" }, hold: HOLD }],
  ])("%s — состояние неизвестно, а не «в порядке»", (_name, diagnostics) => {
    expect(launchNotes(diagnostics)).toEqual([{ key: "s1.state.unknown" }]);
  });
  it("один раздел не подключён — другой виден", () => {
    expect(launchNotes({ start: { ...START, journal: "down" }, hold: null })).toEqual([{ key: "s1.state.journal" }]);
  });
});
