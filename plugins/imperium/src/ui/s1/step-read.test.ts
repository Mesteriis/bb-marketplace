// T1569: ответ `view.launch_gate` приходит извне — берётся только то, что имеет свою форму.
import { describe, expect, it } from "vitest";
import { gateOf } from "./step-read.ts";

describe("разбор допуска пуска", () => {
  it("провайдер и профиль отказа проходят; ответ прежнего сервера разбирается как раньше", () => {
    const refusal = { allowed: false, reason: "executor_not_attested" };
    expect(gateOf({ ...refusal, provider: "claude-code", profileId: "prof-live" })).toStrictEqual({ ...refusal, provider: "claude-code", profileId: "prof-live" });
    expect(gateOf(refusal)).toStrictEqual(refusal);
    expect(gateOf({ allowed: true, reason: null })).toStrictEqual({ allowed: true, reason: null });
  });

  it("прежняя ревизия: что взять, проходит целиком; чужая форма — поля нет (T1572)", () => {
    const refusal = { allowed: false, reason: "executor_not_attested" };
    const newer = { revisionId: "pr2", nodeId: "n1", hostId: "h1", canReassign: true };
    expect(gateOf({ ...refusal, newer })).toStrictEqual({ ...refusal, newer });
    expect(gateOf({ ...refusal, newer: { revisionId: "pr2", nodeId: "n1", canReassign: false, extra: 1 } }))
      .toStrictEqual({ ...refusal, newer: { revisionId: "pr2", nodeId: "n1", canReassign: false } });
    for (const broken of [null, "pr2", { nodeId: "n1", canReassign: true }, { revisionId: "pr2", canReassign: true }, { revisionId: "pr2", nodeId: "n1" }]) {
      expect(gateOf({ ...refusal, newer: broken })).toStrictEqual(refusal);
    }
  });

  it("не строка — поля нет; не форма допуска — источник не подключён", () => {
    expect(gateOf({ allowed: false, reason: 7, provider: 1, profileId: null })).toStrictEqual({ allowed: false, reason: null });
    expect([gateOf(undefined), gateOf({ reason: "frozen" })]).toEqual([null, null]);
  });
});
