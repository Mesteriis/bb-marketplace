// A new agent: name, role, model and Imperium tools (P4-15, outcome 5).
import { useSyncExternalStore, type FormEvent } from "react";
import type { RosterOptions } from "../../core/application/view/roster-read.ts";
import type { NewAgent, ProjectsSnapshot, RosterPort } from "../ports.ts";
import { asksHost, connected, HostField, modelOf, SourceFields, ToolBoxes, type Sources } from "./agent-fields.tsx";
import type { AgentFields, Edit } from "./edits.tsx";
import { namedWell, Report, TextField } from "./fields.tsx";
import { rosterCommandsOf } from "./roster-commands.ts";
import { ProfileTrial } from "./profile-trial.tsx";
import { RoleResources } from "./role-resources.tsx";
import type { RosterTranslator } from "./text.ts";

const SLOT = "agent";

/** The command of the draft; null: something is missing. */
function inputOf(sources: Sources, { name, roleId, model, tools, hostId }: AgentFields): NewAgent | null {
  const chosen = modelOf(sources.models, model);
  if (!namedWell(name) || roleId === "" || chosen === undefined || !connected(sources)) return null;
  return { name: name.trim(), roleId, model: chosen, tools, ...(hostId === "" ? {} : { hostId }) };
}

export function AgentForm({ edit, cancel, t, port, options, sources, linked }: {
  readonly edit: Edit<AgentFields>;
  readonly cancel: (() => void) | undefined;
  readonly t: RosterTranslator;
  readonly port: RosterPort;
  readonly options: RosterOptions;
  readonly sources: Sources;
  readonly linked?: ProjectsSnapshot | undefined;
}) {
  const commands = rosterCommandsOf(port);
  const outcome = useSyncExternalStore(commands.subscribe, () => commands.state().outcomes.get(SLOT));
  const draft = edit.value ?? { name: "", roleId: "", model: "", tools: options.tools.map((tool) => tool.id), hostId: "" };
  const change = (patch: Partial<AgentFields>) => edit.update({ ...draft, ...patch });
  const discard = () => {
    edit.update(undefined);
    commands.forget(SLOT);
    cancel?.();
  };
  const input = inputOf(sources, draft);
  const off = input === null || outcome?.kind === "sending";
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (off) return;
    edit.submitting(input);
    commands.send<NewAgent>(SLOT, input, (body, id) => port.createAgent(body, id));
  };
  return (
    <form data-part="form" onSubmit={submit}>
      <h4>{t("roster.agent.new")}</h4>
      <TextField label={t("roster.agent.name")} value={draft.name} onChange={(name) => change({ name })} />
      <SourceFields t={t} sources={sources} roles={sources.roles} emptyRole={t("roster.agent.choose")} emptyModel={t("roster.agent.choose")}
        roleId={draft.roleId} model={draft.model} onRole={(roleId) => change({ roleId })} onModel={(model) => change({ model })} />
      <ToolBoxes t={t} options={options} chosen={draft.tools} onChange={(tools) => change({ tools })} />
      <RoleResources t={t} port={port} roleId={draft.roleId}
        roleName={sources.roles?.find((one) => one.roleId === draft.roleId)?.name} linked={linked} />
      {asksHost(outcome, draft.hostId) ? <HostField t={t} port={port} value={draft.hostId} onChange={(hostId) => change({ hostId })} /> : null}
      {input === null ? <p data-part="muted">{t("roster.agent.required")}</p> : null}
      <div data-part="buttons">
        {(cancel || edit.value) && <button type="button" onClick={discard}>{t("common.cancel")}</button>}
        <button type="submit" aria-disabled={off}>{t("roster.agent.save")}</button>
      </div>
      <ProfileTrial t={t} port={port} input={{ roleId: draft.roleId, roleRevision: sources.roles?.find((one) => one.roleId === draft.roleId)?.rev,
        hostId: draft.hostId,
        model: modelOf(sources.models, draft.model), tools: draft.tools }} />
      <Report t={t} outcome={edit.value && outcome?.kind === "saved" ? undefined : outcome} />
    </form>
  );
}
