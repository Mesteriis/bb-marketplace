import { isIntroduction } from "../../core/domain/introduction.ts";
import { SCOPE_PATH_HINT, ScopePaths } from "../../core/domain/card-scope.ts";
import type { Definition, Draft, Role, Stage } from "../pipeline/port.ts";
import { invalidQuality, qualityPayload } from "./quality.ts";
import { editor as t, issues } from "../i18n/ru/pipeline.ts";

const usablePaths = (paths: readonly string[]): string[] => paths.filter((path) => path !== "");

function serialize({ roleId, model }: Role) {
  return { role_id: roleId, model: { provider_id: model.providerId, model_id: model.modelId } };
}
export function definitionCommand(d: Definition): Draft {
  const stages = d.stages.map((s) => ({
    key: s.key,
    title: s.title.trim(),
    kind: s.kind,
    ...(s.kind === "owner" && s.decision !== undefined ? { decision: s.decision } : {}),
    ...(s.kind === "owner" && s.live ? { live: { ...serialize(s.live), returns: s.live.returns, card_minutes: s.live.cardMinutes } } : {}),
    ...(s.kind === "fanout" && s.source !== undefined ? { source: s.source } : {}),
    roles: s.roles.map(serialize),
    permission_mode: s.permissionMode,
    parallel: s.parallel,
    produces: s.produces?.trim() || null,
    verify: s.verify.map((v) => (v.kind === "quality" ? qualityPayload(v) : v.kind === "commands" ? v : { kind: v.kind, ...serialize(v) })),
    wait_owner: s.waitOwner,
    returns: s.returns,
    card_minutes: s.cardMinutes,
    ...(s.kind === "owner" || s.changeBudget === undefined ? {} : { change_budget: { ...s.changeBudget, protectedPaths: usablePaths(s.changeBudget.protectedPaths) } }),
  }));
  return {
    name: d.pipelineId ? "pipeline.save" : "pipeline.create",
    scope: {},
    payload: {
      ...(d.pipelineId ? { pipeline_id: d.pipelineId, base_version: d.version } : {}),
      name: d.name.trim(),
      stages,
      limits: { cards: d.limits.cards, run_hours: d.limits.runHours },
    },
  };
}
export function problemOf(s: Stage) {
  if (s.verify.some(invalidQuality)) return issues.quality_range;
  if (!s.title.trim()) return t.required;
  if (s.kind === "owner") {
    if (!s.live) return;
    const { roleId, model, returns, cardMinutes } = s.live;
    if (!roleId || !model.modelId || !model.providerId) return t.missing;
    if (!Number.isInteger(returns) || returns < 0 || returns > 10 || !Number.isInteger(cardMinutes) || cardMinutes < 1 || cardMinutes > 1440) return t.range;
    return;
  }
  const budget = s.changeBudget;
  if (budget && (!Number.isInteger(budget.maxFiles) || budget.maxFiles < 1 || budget.maxFiles > 100_000 ||
    !Number.isInteger(budget.maxLines) || budget.maxLines < 1 || budget.maxLines > 10_000_000)) return t.scopeInvalid;
  if (budget && !ScopePaths.safeParse(usablePaths(budget.protectedPaths)).success) return SCOPE_PATH_HINT;
  if (
    !s.roles.length ||
    [...s.roles, ...s.verify].some((r) => "roleId" in r && (!r.roleId || !r.model.modelId || !r.model.providerId))
  )
    return t.missing;
  if (new Set(s.roles.map((r) => r.roleId)).size !== s.roles.length) return t.duplicate;
  if (
    s.verify.some(
      (v) =>
        v.kind === "agent" &&
        s.roles.some((r) => r.model.providerId === v.model.providerId && r.model.modelId === v.model.modelId),
    )
  )
    return t.same;
  if (![s.parallel, s.cardMinutes, s.returns].every(Number.isInteger) || s.parallel < 1 || s.cardMinutes < 1 || s.returns < 0 || s.parallel > 20 || s.returns > 10 || s.cardMinutes > 1440)
    return t.range;
}
export function problemAt(stages: Stage[], i: number) {
  const s = stages[i];
  if (s.kind === "owner" && i !== stages.length - 1) return t.last;
  const source = s.kind === "fanout" && s.source !== undefined;
  if (source && (!isIntroduction({ stages }) || !stages.slice(0, i).some(stage => stage.kind === "plan" && stage.key === s.source))) return t.pair;
  if (
    (s.kind === "plan" && (!s.produces?.trim() || stages[i + 1]?.kind !== "fanout")) ||
    (s.kind === "fanout" && !source && stages[i - 1]?.kind !== "plan")
  )
    return t.pair;
  return problemOf(s);
}
export const emptyRole = (): Role => ({ roleId: "", roleTitle: "", model: { providerId: "", modelId: "" } });
export function blank(): Stage {
  return {
    key: "stage-" + crypto.randomUUID(),
    title: "",
    kind: "agent",
    roles: [emptyRole()],
    permissionMode: "full",
    parallel: 1,
    produces: null,
    verify: [],
    waitOwner: false,
    returns: 3,
    cardMinutes: 30,
  };
}
