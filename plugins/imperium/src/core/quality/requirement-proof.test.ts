import { describe, expect, it } from "vitest";
import { requirementCounts, requirementOutcome, type RequirementFacts } from "./requirement-proof.ts";
import { RUN_REQUIREMENTS_EXAMPLES } from "../../../tests/support/requirements-examples.ts";

const ready: RequirementFacts = { candidateHead: "checked", allWorkReady: true, stopped: false, proofs: [], gap: "proof_missing" };
const command = { kind: "command", state: "prepared", head: "checked", exitCode: 0, timedOut: false, saved: true } as const;

describe("исход требования", () => {
  it("закрытие карточек и локальный pass не подтверждают пункт", () => {
    expect(requirementCounts([
      requirementOutcome({ ...ready, proofs: [{ ...command, head: "local", state: "pass" }] }),
      requirementOutcome(ready),
    ])).toEqual({ fulfilled: 0, unchecked: 2, failed: 0 });
  });

  it("провал текущего сценария сильнее успеха, сбой запуска считается пропуском", () => {
    const r1 = requirementOutcome({ ...ready, proofs: [command] });
    expect(r1).toEqual({ state: "fulfilled", reason: "command_passed" });
    expect(requirementCounts([r1, requirementOutcome(ready)])).toEqual({ fulfilled: 1, unchecked: 1, failed: 0 });
    const failed = requirementOutcome({ ...ready, proofs: [command, { ...command, exitCode: 1 }] });
    expect(requirementCounts([r1, failed])).toEqual({ fulfilled: 1, unchecked: 0, failed: 1 });
    const unavailable = requirementOutcome({ ...ready, gap: "host_unavailable", proofs: [{ ...command, exitCode: null }] });
    expect(unavailable).toEqual({ state: "unchecked", reason: "host_unavailable" });
  });

  it("смена кандидата, таймаут и незаписанный результат снимают подтверждение", () => {
    expect(requirementCounts([
      requirementOutcome({ ...ready, candidateHead: "changed", proofs: [command] }),
      requirementOutcome({ ...ready, candidateHead: "changed", proofs: [command] }),
    ])).toEqual({ fulfilled: 0, unchecked: 2, failed: 0 });
    expect(requirementOutcome({ ...ready, proofs: [{ ...command, exitCode: 1, timedOut: true }] })).toEqual({
      state: "unchecked", reason: "not_checked_on_candidate",
    });
    expect(requirementOutcome({ ...ready, proofs: [{ ...command, saved: false }] }).state).toBe("unchecked");
  });

  it("ручной вердикт годится лишь с удостоверенной версией и всеми вкладами", () => {
    const manual = { kind: "manual", head: "checked" } as const;
    expect(requirementOutcome({ ...ready, proofs: [manual] })).toEqual({ state: "fulfilled", reason: "manual_passed" });
    expect(requirementOutcome({ ...ready, proofs: [{ ...manual, head: null }] }).state).toBe("unchecked");
    expect(requirementOutcome({ ...ready, allWorkReady: false, proofs: [manual] }).state).toBe("unchecked");
    expect(requirementOutcome({ ...ready, proofs: [manual, { kind: "negative_verdict" }] }).state).toBe("failed");
    expect(requirementOutcome({ ...ready, stopped: true })).toEqual({ state: "failed", reason: "work_stopped" });
  });
});

it("три примера поля requirements различают работу, снимок итога и старую заявку", () => {
  const [working, ready, legacy] = RUN_REQUIREMENTS_EXAMPLES.map((run) => run.requirements);
  expect(working).toMatchObject({ status: "available", mode: "live", resultHead: null, counts: { fulfilled: 0, unchecked: 2, failed: 0 } });
  expect(ready).toMatchObject({ status: "available", mode: "snapshot", checkedHead: "a".repeat(40), resultHead: "b".repeat(40),
    counts: { fulfilled: 1, unchecked: 1, failed: 1 } });
  expect(legacy).toEqual({ status: "legacy" });
});
