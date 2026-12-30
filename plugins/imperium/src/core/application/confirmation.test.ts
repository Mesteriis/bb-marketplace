// P3B-01, проверка (4): подтверждение строится только из сохранённого Result.
import { describe, expect, it } from "vitest";
import { confirmation } from "./confirmation.ts";
import type { Result } from "./result.ts";

const base: Result = { status: "ok", entity_refs: [{ type: "task", id: "t1", rev: 2 }], new_rev: 2, event_id: "e1" };

describe("confirmation", () => {
  it("accepted_pending → status.pending", () => {
    expect(confirmation({ ...base, status: "accepted_pending" })).toEqual({
      i18n_key: "status.pending",
      params: { event_id: "e1", new_rev: 2, entity_count: 1 },
    });
  });
  it("ok → status.ok", () => {
    expect(confirmation(base).i18n_key).toBe("status.ok");
  });
  it("unknown → status.outcome_unknown", () => {
    expect(confirmation({ ...base, status: "unknown", event_id: null }).i18n_key).toBe("status.outcome_unknown");
  });
  it("rejected и conflict берут ключ и параметры ошибки", () => {
    const error = { code: "rev_conflict", i18n_key: "error.rev_conflict", params: { expected: 3, actual: 4 }, retryable: true };
    expect(confirmation({ status: "conflict", entity_refs: [], event_id: null, error })).toEqual({
      i18n_key: "error.rev_conflict", params: { expected: 3, actual: 4 },
    });
    expect(confirmation({ status: "rejected", entity_refs: [], event_id: null, error: { ...error, code: "x", i18n_key: "error.x" } }).i18n_key).toBe("error.x");
  });
  it("rejected без error — запрещённое состояние, подтверждение не выдумывает успех", () => {
    expect(confirmation({ status: "rejected", entity_refs: [], event_id: null }).i18n_key).toBe("status.outcome_unknown");
  });
  it("не читает ничего, кроме Result: те же поля → тот же ответ", () => {
    expect(confirmation({ ...base, status: "accepted_pending" })).toEqual(confirmation({ ...base, status: "accepted_pending" }));
  });
});
