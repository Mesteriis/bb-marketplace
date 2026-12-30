// T1575, ворота качества: пройденный шаг качества привязан к вершине карточки, как последние команды (стык 8).
import { describe, expect, it } from "vitest";
import type { CardFacts } from "./advance.ts";
import { standingRuns } from "./commands.ts";
import type { PipelineCheck, PipelineVersion, VerifyStep } from "./types.ts";

const quality: VerifyStep = { kind: "quality", mode: "no-regression", limits: { complexity: 10, functionLines: 80, fileLines: 600 }, byLanguage: { go: { complexity: 15 } } };
const commands: VerifyStep = { kind: "commands" };
const version = (verify: readonly VerifyStep[]) => ({ stages: [{ key: "build", kind: "fanout", verify }] }) as unknown as PipelineVersion;
const card = (runs: CardFacts["runs"]) => ({ task_id: "t", stage_key: "build", round: 1, head_commit: "new", runs }) as unknown as CardFacts;
const check = (step: number, outcome: "pass" | "fail", commit_sha: string) => ({ task_id: "t", step, round: 1, outcome, commit_sha }) as unknown as PipelineCheck;
const standing = (verify: readonly VerifyStep[], runs: CardFacts["runs"], checks: PipelineCheck[]) =>
  standingRuns(version(verify), [card(runs)], checks, new Set())[0]!.runs;

describe("исход шага качества и вершина", () => {
  it("вершина сменилась — пройденное качество не в силе, ранние команды остаются", () => {
    expect(standing([commands, quality, commands], { 0: "pass", 1: "pass" }, [check(0, "pass", "old"), check(1, "pass", "old")])).toEqual({ 0: "pass" });
  });

  it("на нынешней вершине — в силе; в стадии без команд правило то же", () => {
    expect(standing([quality], { 0: "pass" }, [check(0, "pass", "new")])).toEqual({ 0: "pass" });
    expect(standing([quality], { 0: "pass" }, [check(0, "pass", "old")])).toEqual({});
  });

  it("провал прежней вершины остаётся провалом: по нему карточка возвращается", () => {
    expect(standing([quality], { 0: "fail" }, [check(0, "fail", "old")])).toEqual({ 0: "fail" });
  });
});
