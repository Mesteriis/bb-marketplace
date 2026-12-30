import { trialCommand, trialForm, TRIAL_TIMEOUT_MS, type ProfileTrial, type TrialForm } from "../../domain/profile-trial.ts";
import { mapResourceNames, type ServerPair } from "../../domain/role-resources.ts";
import type { RoleTexts, RoleVersion } from "../../domain/role-versions.ts";
import { allowsExecutor } from "../../domain/executor-providers.ts";
import { canonicalRoleSelection, readRoleVersion } from "../../storage/role-versions.ts";
import { activeTrial, lastTrialForRole, readTrial, reserveTrial, trialForHash, updateTrial } from "../../storage/profile-trials.ts";
import { latestRevision, readProfile } from "../../storage/profiles.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { OperationError, operationError } from "../errors.ts";
import type { OperationContext } from "../registry.ts";
import { executorLimit, launchAttestedProviders } from "../team/team-limits.ts";
import { actionSubjects, isPermissionAction, PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { readCurrentEnvironment } from "../view/environment-read.ts";
import { reject } from "./codes.ts";
import type { OperationDef, authorizeWithGuard } from "./register.ts";
import { checkedRoleText } from "./role-resources.ts";
import { ownNodeOf, requireRev, type RosterDeps } from "./roster.ts";
import { parsePayload } from "./shared.ts";

export interface TrialObservation {
  readonly personalProject: string | undefined;
  readonly executable: boolean | null;
  readonly availableModel: boolean | null;
  readonly skills: readonly string[];
  readonly servers: readonly ServerPair[];
  reserved(trial: ProfileTrial, prompt: string): void;
}

type Plan =
  | { readonly ok: true; readonly hash: string; readonly fingerprint: string; readonly prompt: string; readonly promptHash: string }
  | { readonly ok: false; readonly code: "validation_failed" | "brief_too_large" };

export interface TrialDeps {
  readonly roster: RosterDeps;
  readonly observe: () => TrialObservation | undefined;
  readonly occupied: (reader: SqlReader) => number;
  readonly admitted: (reader: SqlReader) => boolean;
  readonly authorize: ReturnType<typeof authorizeWithGuard>;
  readonly plan: (input: {
    form: TrialForm; role: RoleVersion; roleHash: string; profileHash: string | null; text: RoleTexts;
    selected: RoleVersion["selected"]; actions: readonly string[];
  }, clean: (text: string) => string) => Plan;
}

const grantable = (action: string): boolean => isPermissionAction(action) && actionSubjects(action).includes("agent");
const ref = (id: string, type = "profile_trial") => ({ type, id, rev: 1 });
const current = (ctx: OperationContext, form: TrialForm) => readRoleVersion(ctx.tx, form.roleId) ?? reject("role_not_found");

function profileHash(ctx: OperationContext, form: TrialForm, role: RoleVersion): string | null {
  if (form.profile === undefined) return null;
  const profile = readProfile(ctx.tx, form.profile.id) ?? reject("profile_not_found");
  if (profile.archived) reject("profile_archived");
  if (profile.rev !== form.profile.rev) reject("settings_changed");
  if (profile.department !== role.department) reject("department_change_denied");
  return latestRevision(ctx.tx, profile.id)?.content_hash ?? null;
}

function checkLaunch(deps: TrialDeps, ctx: OperationContext, form: TrialForm, seen: TrialObservation): void {
  if (!deps.admitted(ctx.tx)) reject("node_not_admitted");
  if (form.nodeId !== ownNodeOf(ctx) || readCurrentEnvironment(ctx.tx, form.nodeId, deps.roster.bootId, form.hostId) === null) reject("host_unknown");
  const permission = deps.authorize(ctx, "attempt.start");
  if (!permission?.allowed) throw new OperationError(operationError("permission_denied", { reason: permission?.code ?? "not_granted", ...permission?.params }));
  if (!allowsExecutor(form.model.providerId, launchAttestedProviders(ctx.tx))) reject("model_unavailable");
  if (seen.executable !== true || seen.availableModel !== true) reject("model_unavailable");
  if (ctx.tx.get("SELECT 1 FROM meta WHERE key = ?", ["freeze_new:node:" + form.nodeId]) !== undefined) reject("frozen");
}

function planOf(deps: TrialDeps, ctx: OperationContext, form: TrialForm, seen: TrialObservation) {
  checkLaunch(deps, ctx, form, seen);
  const role = current(ctx, form);
  const template = deps.roster.templates[role.department] ?? { base: [], denied: [] };
  const rights = deps.roster.organization.rights(role.permissions, form.tools);
  if (deps.roster.organization.outside(rights, template, grantable).length !== 0) reject("rights_outside_template");
  const clean = (text: string) => cleanerOf(ctx.tx)?.text(text) ?? text;
  const selected = canonicalRoleSelection(mapResourceNames(form.selected ?? role.selected, clean));
  const text = form.roleText === undefined ? { duties: role.duties, instructions: role.instructions } : {
    duties: checkedRoleText(ctx, "duties", form.roleText.duties), instructions: checkedRoleText(ctx, "instructions", form.roleText.instructions),
  };
  const result = deps.plan({ form, role, roleHash: role.hash, profileHash: profileHash(ctx, form, role), text, selected, actions: PERMISSION_ACTIONS }, clean);
  return result.ok ? result : reject(result.code);
}

function observed(deps: TrialDeps): TrialObservation & { personalProject: string } {
  const seen = deps.observe();
  if (seen?.personalProject === undefined) return reject("trial_unavailable");
  return { ...seen, personalProject: seen.personalProject };
}

function checkCapacity(deps: TrialDeps, ctx: OperationContext): void {
  if (activeTrial(ctx.tx) !== undefined) reject("trial_busy");
  const limit = executorLimit(ctx.tx);
  const live = deps.occupied(ctx.tx);
  if (live >= limit) reject("launch_limit_reached", { limit, live });
}

function cancel(ctx: OperationContext, id: string) {
  const trial = readTrial(ctx.tx, id) ?? reject("trial_unavailable");
  if (trial.finishedAt === undefined) updateTrial(ctx.tx, { ...trial, state: "stopping", endReason: trial.endReason ?? "cancelled" }, ctx.now);
  return { entityRefs: [ref(id)], payload: { trial_id: id, cancelled: true } };
}

function reusable(trial: ProfileTrial | undefined): boolean {
  return trial !== undefined && (trial.finishedAt === undefined || trial.state === "answered" || trial.state === "passed");
}

function resultRef(ctx: OperationContext, roleId: string, match: ProfileTrial | undefined) {
  if (match !== undefined) return [ref(match.id)];
  const previous = lastTrialForRole(ctx.tx, roleId);
  return previous === undefined ? [] : [ref(previous.id, "profile_trial_stale")];
}

export function trialOperations(deps: TrialDeps): readonly OperationDef[] {
  const errors = ["invalid_payload", "scope_mismatch", "permission_denied", "role_not_found", "profile_not_found", "profile_archived",
    "department_change_denied", "settings_changed", "rights_outside_template", "node_not_admitted", "host_unknown", "model_unavailable",
    "validation_failed", "brief_too_large", "trial_unavailable", "trial_busy", "frozen", "launch_limit_reached", "team_limits_invalid"] as const;
  return [
    { name: "profile.validate", errors, handler: (ctx) => {
      requireRev(ctx, "forbidden");
      const form = parsePayload(trialForm, ctx);
      const plan = planOf(deps, ctx, form, observed(deps));
      const existing = trialForHash(ctx.tx, plan.fingerprint);
      if (!reusable(existing)) checkCapacity(deps, ctx);
      return { entityRefs: [ref(plan.hash, "profile_trial_key"), ref(plan.fingerprint, "profile_trial_settings"),
        ...resultRef(ctx, form.roleId, existing)], payload: { hash: plan.hash } };
    } },
    { name: "profile.trial", errors, handler: (ctx) => {
      requireRev(ctx, "forbidden");
      const input = parsePayload(trialCommand, ctx);
      if ("cancelTrialId" in input) return cancel(ctx, input.cancelTrialId);
      const seen = observed(deps);
      const { expectedHash, ...form } = input;
      const plan = planOf(deps, ctx, form, seen);
      if (plan.hash !== expectedHash) reject("settings_changed");
      const existing = trialForHash(ctx.tx, plan.fingerprint);
      if (existing !== undefined && reusable(existing)) {
        return { entityRefs: [ref(existing.id)], payload: { trial_id: existing.id, hash: plan.hash } };
      }
      checkCapacity(deps, ctx);
      const trial: ProfileTrial = {
        id: ctx.newId(), commandId: ctx.envelope.command_id, hash: plan.fingerprint, promptHash: plan.promptHash, roleId: form.roleId,
        projectId: seen.personalProject, hostId: form.hostId, nodeId: form.nodeId, providerId: form.model.providerId, modelId: form.model.modelId,
        state: "checking", startedAt: ctx.now, deadline: ctx.now + TRIAL_TIMEOUT_MS,
      };
      reserveTrial(ctx.tx, trial);
      seen.reserved(trial, plan.prompt);
      return { entityRefs: [ref(trial.id)], payload: { trial_id: trial.id, hash: plan.hash } };
    } },
  ];
}
