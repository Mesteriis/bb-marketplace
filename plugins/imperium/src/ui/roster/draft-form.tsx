// A change of an agent's draft (P4-15): only what the owner changes goes, the server carries the rest over. The name of
// an agent is not changed by `profile.edit`.
import { useId, useSyncExternalStore, type ReactNode, type FormEvent } from "react";
import type { AgentView, RosterOptions } from "../../core/application/view/roster-read.ts";
import type { DraftChange, ProjectsSnapshot, RosterPort } from "../ports.ts";
import { asksHost, connected, HostField, modelOf, SourceFields, ToolBoxes, type Sources } from "./agent-fields.tsx";
import type { Edit, ProfileFields } from "./edits.tsx";
import { Report } from "./fields.tsx";
import { rosterCommandsOf } from "./roster-commands.ts";
import { ProfileTrial } from "./profile-trial.tsx";
import { RoleResources } from "./role-resources.tsx";
import type { RosterTranslator } from "./text.ts";

/** The command of the change; null: nothing is changed or there is no source. */
function inputOf(profileId: string, sources: Sources, { roleId, model, tools, hostId }: ProfileFields): DraftChange | null {
  const chosen = modelOf(sources.models, model);
  if (model && !chosen) return null;
  const change = {
    ...(roleId === "" ? {} : { roleId }),
    ...(chosen === undefined ? {} : { model: chosen }),
    ...(tools === null ? {} : { tools }),
    ...(hostId === "" ? {} : { hostId }),
  };
  return Object.keys(change).length === 0 || !connected(sources) ? null : { profileId, ...change };
}

/** The role and the model the agent has, named at the empty choice: «keep» says what is kept. */
function keptNames(t: RosterTranslator, roles: Sources["roles"], current: AgentView["current"]) {
  if (current === null) return { emptyRole: t("roster.agent.choose"), emptyModel: t("roster.agent.choose") };
  const role = roles?.find((one) => one.roleId === current.roleId)?.name ?? current.roleId;
  return { emptyRole: t("roster.agent.keepRole", { name: role }), emptyModel: t("roster.agent.keepModel", { name: current.model.modelId }) };
}

/** The tools in force, seen without opening anything. */
function CurrentTools({ t, options, current }: { readonly t: RosterTranslator; readonly options: RosterOptions; readonly current: AgentView["current"] }) {
  if (current === null) return <p data-part="muted">{t("roster.agent.currentUnknown")}</p>;
  const names = options.tools.filter((tool) => current.tools.includes(tool.id)).map((tool) => t(tool.titleKey));
  return <p data-part="muted">{t("roster.agent.currentTools", { tools: names.length === 0 ? t("roster.agent.noTools") : names.join(", ") })}</p>;
}

export function DraftForm({ edit, publish, t, port, options, sources, agent, linked }: {
  readonly edit: Edit<ProfileFields>;
  readonly publish: (clean: boolean) => ReactNode;
  readonly t: RosterTranslator;
  readonly port: RosterPort;
  readonly options: RosterOptions;
  readonly sources: Sources;
  readonly linked?: ProjectsSnapshot | undefined;
  readonly agent: AgentView;
}) {
  const formId = useId();
  const commands = rosterCommandsOf(port);
  const slot = `draft:${agent.profileId}`;
  const outcome = useSyncExternalStore(commands.subscribe, () => commands.state().outcomes.get(slot));
  const change = edit.value ?? { roleId: "", model: "", tools: null, hostId: "" };
  const update = (patch: Partial<ProfileFields>) => {
    const next = { ...change, ...patch };
    edit.update(next.roleId || next.model || next.tools || next.hostId ? next : undefined);
  };
  const discard = () => {
    edit.update(undefined);
    commands.forget(slot);
  };
  const roleId = change.roleId || agent.current?.roleId || "";
  const input = inputOf(agent.profileId, sources, change);
  const off = input === null || outcome?.kind === "sending";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (off) return;
    // `expectedRev` is the revision of the profile record from the latest read, not the number of a revision body.
    const sent = { input, expectedRev: agent.profileRev };
    edit.submitting(sent);
    commands.send(slot, sent, (body, id) => port.saveDraft(body.input, body.expectedRev, id));
  };
  return (
    <>
    <form id={formId} data-part="form" onSubmit={submit}>
      <SourceFields t={t} sources={sources} roles={sources.roles && sources.roles.filter((role) => role.department === agent.department)}
        {...keptNames(t, sources.roles, agent.current)} roleId={change.roleId} model={change.model} onRole={(roleId) => update({ roleId })} onModel={(model) => update({ model })} />
      <ToolBoxes t={t} options={options} chosen={change.tools ?? agent.current?.tools ?? []} onChange={(tools) => {
        const current = agent.current?.tools;
        const same = current && current.length === tools.length && current.every((tool) => tools.includes(tool));
        update({ tools: same && outcome?.kind !== "sending" ? null : tools });
      }} />
      <RoleResources t={t} port={port} roleId={roleId} roleName={sources.roles?.find((one) => one.roleId === roleId)?.name} linked={linked} />
      {agent.current === null || agent.current.tools.length === 0 ? <CurrentTools t={t} options={options} current={agent.current} /> : null}
      {asksHost(outcome, change.hostId) ? <HostField t={t} port={port} value={change.hostId} onChange={(hostId) => update({ hostId })} /> : null}
      <p data-part="note">{t(!edit.value ? "roster.notice" : "roster.editing")}</p>
      <Report t={t} outcome={edit.value && outcome?.kind === "saved" ? undefined : outcome} />
    </form>
    <ProfileTrial t={t} port={port} input={{
      roleId, roleRevision: sources.roles?.find((one) => one.roleId === roleId)?.rev,
      profile: { id: agent.profileId, rev: agent.profileRev }, hostId: change.hostId,
      model: change.model === "" ? agent.current?.model : modelOf(sources.models, change.model),
      tools: change.tools ?? agent.current?.tools ?? [],
    }} />
    <div data-part="buttons">
      {edit.value && <button type="button" onClick={discard}>{t("common.cancel")}</button>}
      <button type="submit" form={formId} aria-disabled={off} title={t("roster.agent.nothing")}>{t("roster.agent.saveDraft")}</button>
      {publish(!edit.value && outcome?.kind !== "sending")}
    </div>
    </>
  );
}
