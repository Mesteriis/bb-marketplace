// P3D-03f: таблица исходов карточки — по строке на тест; ожидания литералами из карточки.
import { describe, expect, it } from "vitest";
import { decidePresence, type Observation } from "./thread-presence.ts";

const seen = (over: { status?: string; archivedAt?: number; deletedAt?: number } = {}): Observation =>
  ({ kind: "snapshot", status: over.status ?? "idle", archivedAt: over.archivedAt ?? null, deletedAt: over.deletedAt ?? null });
const decide = (observation: Observation, over: { attempt?: string; asked?: boolean; stopRequired?: boolean } = {}) =>
  decidePresence({ attemptState: over.attempt ?? "running", observation, asked: over.asked ?? false, stopRequired: over.stopRequired ?? false });
const NONE = { kind: "none" };
const STOPPED = (status: string) => ({ kind: "stop_done", status });

describe("decidePresence: таблица исходов", () => {
  it("строка 2: чтение не удалось — ничего", () => {
    expect(decide({ kind: "unread" })).toEqual(NONE);
    expect(decide({ kind: "unread" }, { attempt: "stop_requested" })).toEqual(NONE);
  });
  it("строка 3: вопрос уже есть — ничего, какой бы тред ни был", () => {
    expect(decide({ kind: "not_found" }, { asked: true })).toEqual(NONE);
    expect(decide(seen({ archivedAt: 5 }), { asked: true, attempt: "stop_requested" })).toEqual(NONE);
  });
  it.each([["не найден", { kind: "not_found" } as Observation, "not_found"], ["удалён", seen({ deletedAt: 5 }), "deleted"], ["в архиве", seen({ archivedAt: 5 }), "archived"], ["stopping", seen({ status: "stopping" }), "stopping"]] as const)(
    "строка 4: остановку просили, тред %s — остановка состоялась, вопроса нет", (_name, observation, status) => {
      expect(decide(observation, { attempt: "stop_requested", stopRequired: true })).toEqual(STOPPED(status));
      expect(decide(observation, { attempt: "stop_requested" })).toEqual(STOPPED(status));
    });
  // T1560: архив ход сразу не останавливает.
  it.each(["active", "pending", "starting", "stopping", "unknown"])("строка 4: тред в архиве со статусом %s — ещё останавливается", (status) => {
    expect(decide(seen({ archivedAt: 5, status }), { attempt: "stop_requested", stopRequired: true })).toEqual(NONE);
  });
  it.each(["idle", "error"])("строка 4: тред в архиве со статусом %s — остановка состоялась", (status) => {
    expect(decide(seen({ archivedAt: 5, status }), { attempt: "stop_requested" })).toEqual(STOPPED("archived"));
  });
  it("строки 5–7: порядок — не найден, удалён, архивирован", () => {
    expect(decide({ kind: "not_found" })).toEqual({ kind: "gone", attemptTo: "lost", reason: "not_found" });
    expect(decide(seen({ deletedAt: 5, archivedAt: 4, status: "stopping" }))).toEqual({ kind: "gone", attemptTo: "lost", reason: "deleted" });
    expect(decide(seen({ archivedAt: 4, status: "stopping" }))).toEqual({ kind: "gone", attemptTo: "lost", reason: "archived" });
  });
  it("строка 8: stopping без требования остановки — остановлен вне Империума", () => {
    expect(decide(seen({ status: "stopping" }))).toEqual({ kind: "gone", attemptTo: "stopped", reason: "stopped_outside" });
    expect(decide(seen({ status: "stopping" }), { stopRequired: true })).toEqual(NONE);
  });
  it.each(["active", "error", "idle", "pending", "starting", "unknown"])("строка 9: статус %s — ничего (idle после ручной остановки неотличим)", (status) => {
    expect(decide(seen({ status }))).toEqual(NONE);
    expect(decide(seen({ status }), { attempt: "stop_requested" })).toEqual(NONE);
  });
});
