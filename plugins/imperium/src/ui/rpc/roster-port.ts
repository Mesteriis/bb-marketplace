import type { ActiveTrial, TrialOptions, TrialStatus, TrialWarnings } from "../../core/domain/profile-trial.ts";
// P4-15: порт раздела «Агенты» поверх RPC панели.
import type { ModelChoice, RoleView, AgentView, RosterOptions } from "../../core/application/view/roster-read.ts";
import type { RoleDetails } from "../../core/domain/role-versions.ts";
import type { RoleResources, RoleSelection } from "../../core/domain/role-resources.ts";
import type { Named } from "./board-port.ts";
import type { CommandSender, PanelCommand, Sent } from "../owner/command-sender.ts";
import type { RosterAnswer, RosterPort } from "../ports.ts";
import { ownDiagnostics } from "./diagnostics.ts";
import type { PanelRpc } from "./panel-rpc.ts";
import { read } from "./read.ts";

const wireModel = ({ providerId, modelId }: ModelChoice) => ({ provider_id: providerId, model_id: modelId });

const wireSelection = ({ skills, servers }: RoleSelection) => ({
  skills, servers: servers.map(({ pluginId, serverId }) => ({ plugin_id: pluginId, server_id: serverId })),
});

/** Только названное: сервер переносит остальное из текущей ревизии. */
const given = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));

const UNKNOWN: RosterAnswer = { ok: false, code: "unknown", retryable: true };

function answerOf(sent: Sent): RosterAnswer {
  if (sent.kind === "not_sent") return { ok: false, code: "cancelled", retryable: true };
  const { status, error, entity_refs } = sent.result;
  const ref = entity_refs[0];
  if (status === "ok") return ref === undefined ? UNKNOWN : { ok: true, id: ref.id, rev: ref.rev };
  if ((status !== "rejected" && status !== "conflict") || error === undefined) return UNKNOWN;
  return { ok: false, code: error.code, params: error.params, retryable: error.retryable };
}

/** Хосты с текущей записью среды; чужая форма раздела — «не прочитано», а не пустой перечень. */
function hostsOf(diagnostics: unknown): readonly string[] | null {
  const rows = (diagnostics as { environment?: unknown } | null)?.environment;
  if (!Array.isArray(rows)) return null;
  const current = (rows as { hostId?: unknown; current?: unknown }[])
    .filter((row) => row?.current === true && typeof row.hostId === "string").map((row) => row.hostId as string);
  return [...new Set(current)];
}

export function rosterPort(rpc: PanelRpc, commands: CommandSender, changed: () => void, named: Named): RosterPort {
  const diagnostics = ownDiagnostics(rpc);
  /** Ревизии агентов из последнего чтения: по ним отправитель видит, что подписанное устарело (D805). */
  const revs = new Map<string, number>();

  async function send(command: Omit<PanelCommand, "scope">, profileId?: string): Promise<RosterAnswer> {
    const { expectedRev } = command;
    const current = () => (expectedRev === undefined ? undefined : (revs.get(profileId!) ?? expectedRev));
    const answer = answerOf(await commands.submit({ ...command, scope: {} }, { current, reload: changed }));
    if (answer.ok) changed();
    return answer;
  }

  return {
    trialOptions: (roleId, profileId) => read<TrialOptions>(rpc, "view.profile_trial", given({ roleId, profileId })),
    trial: (trialId) => read<TrialStatus>(rpc, "view.profile_trial", { trialId }),
    activeTrial: () => read<ActiveTrial | null>(rpc, "view.profile_trial", { active: true }),
    async validateTrial(input, commandId) {
      const sent = await commands.submit({ name: "profile.validate", payload: input, scope: {}, commandId }, { current: () => undefined, reload: changed });
      const result = answerOf(sent);
      if (!result.ok) return result;
      if (sent.kind !== "answer") return { ok: false, code: "unknown" };
      const refs = sent.result.entity_refs;
      const fingerprint = refs.find((ref) => ref.type === "profile_trial_settings")?.id ?? result.id;
      return { ok: true, hash: result.id, fingerprint, trialId: refs.find((ref) => ref.type === "profile_trial" || ref.type === "profile_trial_stale")?.id,
        warnings: (sent.result as typeof sent.result & { warnings?: TrialWarnings }).warnings };
    },
    startTrial: (input, commandId) => send({ name: "profile.trial", payload: input, commandId }),
    options: () => read<RosterOptions>(rpc, "view.roster_options"),
    async roles() {
      const roles = await read<readonly RoleView[] | null>(rpc, "view.roles");
      for (const { roleId, name } of roles ?? []) named(roleId, name);
      return roles;
    },
    async agents() {
      const agents = await read<readonly AgentView[]>(rpc, "view.agents");
      for (const { profileId, profileRev, name } of agents) {
        revs.set(profileId, profileRev);
        named(profileId, name);
      }
      return agents;
    },
    models: () => read<readonly ModelChoice[] | null>(rpc, "view.models"),
    hosts: () => diagnostics.read().then(hostsOf, () => null),
    roleResources: (roleId, projectId) => read<RoleResources>(rpc, "view.role_resources", given({ roleId, projectId })),
    roleDetails: (roleId, projectId) => read<RoleDetails>(rpc, "view.role_resources", given({ roleId, projectId, versions: true })),
    saveRole: ({ selected, ...input }, commandId) => send({
      commandId, name: "role.save", payload: { ...input, selected: wireSelection(selected) },
    }),
    copyRole: (input, commandId) => send({ commandId, name: "role.copy", payload: { ...input } }),
    setRoleResources: ({ roleId, expected, ...selected }, commandId) => send({
      commandId, name: "role.resources.set", payload: { role_id: roleId, ...wireSelection(selected), expected: wireSelection(expected) },
    }),
    createRole: ({ name, department, permissions }, commandId) =>
      send({ commandId, name: "role.create", payload: { name, department, permissions } }),
    createAgent: ({ name, roleId, model, tools, hostId }, commandId) =>
      send({ commandId, name: "profile.create", payload: given({ name, role_id: roleId, model: wireModel(model), tools, host_id: hostId }) }),
    saveDraft: ({ profileId, roleId, model, tools, hostId }, expectedRev, commandId) => send({
      commandId, name: "profile.edit", expectedRev,
      payload: given({ profile_id: profileId, role_id: roleId, model: model && wireModel(model), tools, host_id: hostId }),
    }, profileId),
    publish: ({ profileId, revisionId, expectedRev, grant, byOwnerKey }, commandId) => send({
      commandId, name: "profile.publish", expectedRev, ...(byOwnerKey === undefined ? {} : { byOwnerKey }),
      payload: given({ profile_id: profileId, revision_id: revisionId, grant: grant && { content_hash: grant.contentHash, widened: grant.widened } }),
    }, profileId),
    setArchived: ({ profileId, expectedRev, archived }, commandId) => send({
      commandId, name: "profile.archive", expectedRev, payload: { profile_id: profileId, archived },
    }, profileId),
  };
}
