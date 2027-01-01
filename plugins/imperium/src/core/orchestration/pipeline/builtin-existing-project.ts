import { INTRODUCTION_PIPELINE } from "../../domain/introduction.ts";
import { INTRODUCTION_SCHEME_STAGE, SCHEME_ROLES, schemeStage } from "./builtin-scheme.ts";
import type { ModelFamily } from "./builtin-development.ts";
import type { ModelRef, PipelineDefinition, WorkStage } from "./types.ts";

export const EXISTING_PROJECT_TITLE = "Знакомство с проектом";
export const INTRODUCTION_ROLE = "imperium-introduction";
export const EXISTING_PROJECT_ROLES = [{
  id: INTRODUCTION_ROLE, name: "Аналитик знакомства", department: "mechanicus",
  permissions: ["task.view", "workspace.write", "result.report", "task.update", "review.request"],
}, ...SCHEME_ROLES] as const;

export function existingProjectPipeline(model: (family: ModelFamily) => ModelRef) {
  const work = (key: string, title: string, kind: WorkStage["kind"], extra?: Partial<WorkStage>): WorkStage => ({
    key, title, kind, roles: [{ role: INTRODUCTION_ROLE, model: model(key === "ex-recheck" ? "opus" : "sonnet") }],
    permissionMode: "accept-edits", parallel: 4, verify: [], waitOwner: false, returns: 2, cardMinutes: 30, ...extra,
  });
  const definition: PipelineDefinition = {
    stages: [
      work("ex-split", "Разметка", "plan", { produces: "docs/imperium/{run}/plan.json" }),
      work("ex-read", "Чтение", "fanout"),
      work("ex-map", "Карта", "agent", { produces: "docs/imperium/{run}/map.json" }),
      schemeStage(model("sonnet"), INTRODUCTION_SCHEME_STAGE),
      work("ex-review", "Ревью", "fanout", { source: "ex-split" }),
      work("ex-recheck", "Перепроверка", "fanout", { source: "ex-split" }),
      work("ex-merge", "Сведение повторов", "agent", { parallel: 1, produces: "docs/imperium/{run}/merge.json" }),
      { key: "ex-record", title: "Бэклог", kind: "owner", decision: "existing-project" },
    ],
    limits: { cards: 170, runHours: 24 },
  };
  return { id: INTRODUCTION_PIPELINE, name: EXISTING_PROJECT_TITLE, definition };
}
