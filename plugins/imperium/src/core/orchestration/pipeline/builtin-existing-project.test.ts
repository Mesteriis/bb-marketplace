import { describe, expect, it } from "vitest";
import { existingProjectPipeline } from "./builtin-existing-project.ts";
import { checkDefinition } from "./definition.ts";

const model = (model_id: string) => ({ provider_id: "claude-code", model_id });
const { definition } = existingProjectPipeline(model);
const [split, read, map, scheme, review, recheck, merge, record] = definition.stages;

describe("определение знакомства", () => {
  it("закрепляет сроки, параллельность, возвраты и модели", () => {
    expect(definition.limits).toEqual({ cards: 170, runHours: 24 });
    expect(definition.stages.flatMap(stage => stage.kind === "owner" ? [] : [[stage.key, stage.roles[0]?.model.model_id, stage.parallel, stage.returns]]))
      .toEqual([["ex-split", "sonnet", 4, 2], ["ex-read", "sonnet", 4, 2], ["ex-map", "sonnet", 4, 2], ["ex-scheme", "sonnet", 1, 2],
        ["ex-review", "sonnet", 4, 2], ["ex-recheck", "opus", 4, 2], ["ex-merge", "sonnet", 1, 2]]);
  });

  it("принимает только более ранний план как источник", () => {
    expect(checkDefinition(definition).ok).toBe(true);
    expect(checkDefinition({ ...definition, stages: [split, read, map, scheme, { ...review, source: "ex-map" }, recheck, merge, record] }))
      .toEqual({ ok: false, issues: [{ stage_key: "ex-review", field: "source", code: "kind_order" }] });
    expect(checkDefinition({ ...definition, stages: [split, read, map, scheme, { ...review, source: "ex-review" }, recheck, merge, record] }))
      .toEqual({ ok: false, issues: [{ stage_key: "ex-review", field: "source", code: "kind_order" }] });
    expect(checkDefinition({ ...definition, stages: [
      split, { ...read, source: "later" }, map, scheme, { ...split, key: "later", produces: "docs/imperium/{run}/later.json" }, review, recheck, merge, record,
    ] })).toEqual({ ok: false, issues: [{ stage_key: "ex-read", field: "source", code: "kind_order" }] });
  });

  it("сохраняет порядок и обязательную проверку обычного исполнения", () => {
    expect(checkDefinition({ ...definition, stages: [split, read, map, { key: "owner", kind: "owner", title: "Итог" }] }))
      .toEqual({ ok: false, issues: [{ stage_key: "ex-read", field: "verify", code: "verify_empty" }] });
    expect(checkDefinition({ ...definition, stages: [split, read, map, review, { key: "owner", kind: "owner", title: "Итог" }] }))
      .toEqual({ ok: false, issues: [
        { stage_key: "ex-read", field: "verify", code: "verify_empty" },
        { stage_key: "ex-review", field: "kind", code: "kind_order" },
        { stage_key: "ex-review", field: "source", code: "kind_order" },
        { stage_key: "ex-review", field: "verify", code: "verify_empty" },
      ] });
  });
});

it("закрепляет состав только за id знакомства", () => {
  const limits = { cards: 100, runHours: 12 };
  expect(checkDefinition({ ...definition, limits }, undefined, "existing-project").ok).toBe(true);
  expect(checkDefinition(definition, undefined, "copy")).toEqual({
    ok: false, issues: [{ stage_key: null, field: "stages", code: "introduction_fixed" }],
  });
  const changed = { ...definition, stages: [split, { ...read, key: "read-other" }, map, scheme, review, recheck, merge, record] };
  expect(checkDefinition(changed, undefined, "existing-project")).toEqual({
    ok: false, issues: [{ stage_key: null, field: "stages", code: "introduction_fixed" }],
  });
});

it("после перепроверки закрепляет одну карточку Sonnet с файлом сведения", () => {
  expect(definition.stages.slice(-3).map(stage => [stage.key, stage.kind, stage.produces ?? null])).toEqual([
    ["ex-recheck", "fanout", null], ["ex-merge", "agent", "docs/imperium/{run}/merge.json"], ["ex-record", "owner", null],
  ]);
  expect(definition.stages.at(-2)).toMatchObject({ title: "Сведение повторов", parallel: 1, roles: [{ model: { model_id: "sonnet" } }] });
  expect(checkDefinition({ ...definition, stages: definition.stages.filter(stage => stage.key !== "ex-merge") }, undefined, "existing-project"))
    .toEqual({ ok: false, issues: [{ stage_key: null, field: "stages", code: "introduction_fixed" }] });
});
