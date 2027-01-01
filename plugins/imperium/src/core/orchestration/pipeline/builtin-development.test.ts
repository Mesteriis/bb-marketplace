// К1 (T1575): «Разработка» — данные, прошедшие ту же проверку, что и конвейер владельца. Значения выписаны из проекта.
import { describe, expect, it } from "vitest";
import { DEVELOPMENT_ROLES, developmentPipeline } from "./builtin-development.ts";
import { checkDefinition } from "./definition.ts";
import type { VerifyStep, WorkStage } from "./types.ts";

const MODELS = { sonnet: "claude-sonnet-5-6", opus: "claude-opus-5-6", haiku: "claude-haiku-5-5" };
const { definition } = developmentPipeline((family) => ({ provider_id: "claude-code", model_id: MODELS[family] }));
const work = definition.stages.filter((stage): stage is WorkStage => stage.kind !== "owner");
const models = (list: readonly { model: { model_id: string } }[]) => list.map((entry) => entry.model.model_id);
const step = (entry: VerifyStep) => (entry.kind === "agent" ? `${entry.role} ${entry.model.model_id}` : entry.kind);

describe("конвейер «Разработка»", () => {
  it("проходит проверку версии", () => {
    expect(checkDefinition(definition)).toEqual({ ok: true, definition });
  });

  it("пять стадий по порядку", () => {
    expect(definition.stages.map((stage) => [stage.title, stage.kind])).toEqual([
      ["Требования", "agent"], ["Архитектура", "agent"], ["План работ", "plan"], ["Исполнение", "fanout"], ["Приёмка", "owner"],
    ]);
  });

  it("авторы на Sonnet, ревью на Opus; в исполнении команды, качество, ревью, тестировщик на Haiku и снова команды", () => {
    expect(work.flatMap((stage) => models(stage.roles))).toEqual(Array(5).fill("claude-sonnet-5-6"));
    expect(work.map((stage) => stage.verify.map(step))).toEqual([
      ["imperium-reviewer claude-opus-5-6"],
      ["imperium-reviewer claude-opus-5-6"],
      ["imperium-reviewer claude-opus-5-6"],
      ["commands", "quality", "imperium-reviewer claude-opus-5-6", "imperium-tester claude-haiku-5-5", "commands"],
    ]);
  });

  it("пределы и режим по умолчанию", () => {
    expect(definition.limits).toEqual({ cards: 40, runHours: 12 });
    expect(work.map((stage) => [stage.permissionMode, stage.parallel, stage.returns, stage.cardMinutes, stage.waitOwner])).toEqual([
      ["full", 1, 3, 60, false], ["full", 1, 3, 60, false], ["full", 1, 3, 60, false], ["full", 5, 3, 60, false],
    ]);
  });

  it("каждая названная роль есть в перечне ролей", () => {
    expect(definition.stages.at(-1)).toMatchObject({ kind: "owner", live: {
      role: "imperium-acceptor", model: { provider_id: "claude-code", model_id: "claude-haiku-5-5" }, returns: 2, cardMinutes: 30,
    } });
    const named = definition.stages.flatMap(stage => stage.kind === "owner" ? (stage.live ? [stage.live] : [])
      : [...stage.roles, ...stage.verify.filter(entry => entry.kind === "agent")]);
    expect([...new Set(named.map(({ role }) => role))].sort()).toEqual([
      "imperium-acceptor", "imperium-analyst", "imperium-architect", "imperium-developer", "imperium-lead", "imperium-reviewer", "imperium-tester",
    ]);
    expect(DEVELOPMENT_ROLES.map(role => role.id).sort()).toEqual([
      "imperium-acceptor", "imperium-analyst", "imperium-architect", "imperium-developer", "imperium-lead", "imperium-reviewer", "imperium-tester",
    ]);
  });
});
