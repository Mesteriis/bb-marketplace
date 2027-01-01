import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ROLE_DUTIES_LIMIT, ROLE_INSTRUCTIONS_LIMIT, type RoleDetails, type RoleVersion } from "../../core/domain/role-versions.ts";
import type { ProjectsSnapshot, RoleEdit, RosterPort } from "../ports.ts";
import { useRead } from "../state/use-read.ts";
import { Action, Choice, ReadFailed, Report } from "./fields.tsx";
import type { ModelChoice } from "../../core/application/view/roster-read.ts";
import { ProfileTrial } from "./profile-trial.tsx";
import { RoleComparison } from "./role-diff.tsx";
import { localProjects, ResourceLists, sameSelection, serverName } from "./role-resources.tsx";
import { rosterCommandsOf, type Outcome } from "./roster-commands.ts";
import { BridgeControls, ToolsetControls, ToolsetStatus } from "./role-toolset.tsx";
import type { RosterTranslator } from "./text.ts";

interface Props {
  readonly t: RosterTranslator;
  readonly port: RosterPort;
  readonly roleId: string;
  readonly linked: ProjectsSnapshot | undefined;
  readonly onCopy: (id: string) => void;
  readonly models?: readonly ModelChoice[] | null | undefined;
  readonly fallbackModel?: ModelChoice | undefined;
}

const initial = ({ roleId, version, duties, instructions, selected, strict, builtins, bridge }: RoleVersion): RoleEdit =>
  ({ roleId, expectedVersion: version, duties, instructions, selected,
    ...(strict === undefined ? {} : { strict }), ...(builtins === undefined ? {} : { builtins }), ...(bridge === undefined ? {} : { bridge }) });

function useRoleEditor({ port, roleId, onCopy }: Props, projectId: string) {
  const [draft, setDraft] = useState<RoleEdit>();
  const [beforeReload, setBeforeReload] = useState<RoleDetails>();
  const [conflict, setConflict] = useState(false);
  const commands = rosterCommandsOf(port);
  const slot = "role-edit:" + roleId;
  const copySlot = "role-copy:" + roleId;
  const result = useSyncExternalStore(commands.subscribe, () => commands.state().outcomes.get(slot));
  const copied = useSyncExternalStore(commands.subscribe, () => commands.state().outcomes.get(copySlot));
  const { data, load, failed } = useRead(() => port.roleDetails!(roleId, projectId || undefined), "", projectId);
  const handled = useRef(result);
  const handledCopy = useRef<Outcome>(undefined);
  useEffect(() => {
    if (handled.current === result) return;
    handled.current = result;
    if (result?.kind === "saved" || (result?.kind === "refused" && result.refusal.code === "settings_changed")) {
      setBeforeReload(data);
      setConflict(result.kind === "refused");
      if (result.kind === "saved") setDraft(undefined);
      load();
    }
  }, [result, data, load]);
  useEffect(() => {
    if (handledCopy.current === copied) return;
    handledCopy.current = copied;
    if (copied?.kind === "refused" && copied.refusal.code === "settings_changed") load();
    if (copied?.kind === "saved") {
      commands.forget(copySlot);
      onCopy(copied.id);
    }
  }, [copied, commands, copySlot, load, onCopy]);
  const edit = (next: RoleEdit) => {
    commands.forget(slot);
    setDraft(next);
  };
  const takeCurrent = () => {
    setConflict(false);
    setDraft(undefined);
    commands.forget(slot);
  };
  const submit = (body: RoleEdit) => commands.send(slot, body, port.saveRole!);
  const copy = (expectedVersion: number) => commands.send(copySlot, { roleId, expectedVersion }, port.copyRole!);
  const busy = result?.kind === "sending" || copied?.kind === "sending" || (beforeReload !== undefined && beforeReload === data);
  return { data, load, failed, busy, draft, edit, submit, copy, result, copied, conflict, takeCurrent };
}

function sameNames(left: readonly string[] = [], right: readonly string[] = []): boolean {
  return left.length === right.length && left.every(name => right.includes(name));
}

function sameToolset(a: Pick<RoleEdit, "selected" | "strict" | "builtins" | "bridge">, b: typeof a): boolean {
  return (a.strict ?? false) === (b.strict ?? false) && sameNames(a.builtins, b.builtins)
    && sameNames(a.bridge, b.bridge) && sameSelection(a.selected, b.selected);
}

const unchanged = (edit: RoleEdit, previous: RoleVersion): boolean =>
  edit.duties === previous.duties && edit.instructions === previous.instructions && sameToolset(edit, previous);

export function RoleEditor(props: Props) {
  const { t, port, linked } = props;
  const [projectId, setProject] = useState("");
  const editor = useRoleEditor(props, projectId);
  const { data, draft, result, copied, load, failed } = editor;
  const start = data?.currentVersion;
  const input = draft ?? (start && initial(start));

  return <>
    {start && <header data-part="profile"><h4>{start.name}</h4><small data-part="version">{t("roster.version", { revNo: start.version })}</small></header>}
    {failed && <ReadFailed t={t} text={t("roster.resources.failed")} retry={load} />}
    {!data && !failed && <p role="status">{t("common.loading")}</p>}
    {data && input && <>
      <ToolsetStatus t={t} data={data} />
      <RoleFields t={t} data={data} editor={editor} input={input} canCopy={port.copyRole !== undefined} />
      <RoleCatalog t={t} data={data} input={input} busy={editor.busy} update={editor.edit} reload={load}
        project={{ id: projectId, choose: setProject, linked }} />
      <ProfileTrial t={t} port={port} input={{ roleId: input.roleId, roleRevision: start?.version, useRolePair: true, models: props.models, model: props.fallbackModel,
        roleText: { duties: input.duties, instructions: input.instructions }, selected: input.selected }} />
      <RoleComparison t={t} current={data.currentVersion} previous={data.versions.slice(1)} />
    </>}
    <Report t={t} outcome={result} />
    <Report t={t} outcome={copied} />
  </>;
}

function RoleFields({ t, data, editor, input, canCopy }: {
  readonly t: RosterTranslator; readonly data: RoleDetails; readonly editor: ReturnType<typeof useRoleEditor>;
  readonly input: RoleEdit; readonly canCopy: boolean;
}) {
  const { busy, failed, edit, submit, copy } = editor;
  const locked = busy || failed;
  const start = data.currentVersion;
  const dirty = !unchanged(input, start);
  const tooLong = input.duties.trim().length > ROLE_DUTIES_LIMIT || input.instructions.trim().length > ROLE_INSTRUCTIONS_LIMIT;
  const skipped = start.copiedFrom?.skippedServers ?? [];
  const defaults = data.defaultToolset === undefined ? undefined : {
    selected: { skills: data.defaultToolset.skills, servers: data.defaultToolset.servers },
    strict: data.defaultToolset.strict, builtins: data.defaultToolset.builtins, bridge: data.defaultToolset.bridge,
  };
  return <>
    <RoleWords t={t} input={input} busy={busy} edit={edit} />
    {defaults && !sameToolset(input, defaults) &&
      <Action off={locked} onClick={() => edit({ ...input, ...defaults })}>{t("roster.toolset.defaultOffer")}</Action>}
    {editor.conflict
      ? <ConflictChoice t={t} current={start} waiting={locked} tooLong={tooLong} input={input} editor={editor} />
      : <div data-part="buttons">
        {canCopy && <Action off={locked || dirty} onClick={() => copy(start.version)}>{t("roster.role.copy")}</Action>}
        <Action off={locked || tooLong || !dirty} onClick={() => submit(input)}>{t("roster.role.save")}</Action>
      </div>}
    {skipped.length > 0 && <p role="status">{t("roster.role.skipped", { names: skipped.map(serverName).join(", ") })}</p>}
    {data.typicalDuties.length > 0 && <details>
      <summary>{t("roster.role.typical")}</summary><ul>{data.typicalDuties.map((duty) => <li key={duty}>{duty}</li>)}</ul>
    </details>}
  </>;
}

function ConflictChoice({ t, current, waiting, tooLong, input, editor }: {
  readonly t: RosterTranslator; readonly current: RoleVersion; readonly waiting: boolean; readonly tooLong: boolean;
  readonly input: RoleEdit; readonly editor: ReturnType<typeof useRoleEditor>;
}) {
  if (waiting) return null;
  return <section data-part="role-conflict">
    <strong>{t("roster.role.newConflict", { version: current.version })}</strong>
    <dl>
      <dt>{t("roster.role.duties")}</dt><dd>{current.duties || "—"}</dd>
      <dt>{t("roster.role.instructions")}</dt><dd>{current.instructions || "—"}</dd>
      <dt>{t("roster.resources.title")}</dt><dd>{resourceSummary(initial(current))}</dd>
    </dl>
    <div data-part="buttons">
      <Action off={false} onClick={editor.takeCurrent}>{t("roster.role.takeCurrent")}</Action>
      <Action off={tooLong} onClick={() => editor.submit({ ...input, expectedVersion: current.version })}>{t("roster.role.overwrite")}</Action>
    </div>
  </section>;
}

const resourceSummary = ({ selected, bridge }: RoleEdit): string =>
  [...selected.skills, ...selected.servers.map(serverName), ...(bridge ?? [])].join(", ") || "—";

function RoleCatalog({ t, data, input, busy, update, reload, project }: {
  readonly t: RosterTranslator; readonly data: RoleDetails; readonly input: RoleEdit; readonly busy: boolean;
  readonly update: (next: RoleEdit) => void;
  readonly reload: () => void;
  readonly project: { readonly id: string; readonly choose: (value: string) => void; readonly linked: ProjectsSnapshot | undefined };
}) {
  const selected = resourceSummary(input);
  return <details data-part="role-resource-catalog" onToggle={event => { if (event.currentTarget.open) reload(); }}>
    <summary data-part="role-resource-summary" title={selected}>{t("roster.resources.title")} · {selected}</summary>
    <ToolsetControls t={t} input={input} busy={busy} update={update} />
    <Choice t={t} label={t("roster.resources.project")} empty={t("roster.resources.chooseProject")}
      value={project.id} options={localProjects(project.linked)} onChange={project.choose} />
    {data.projectSkill && data.currentVersion.toolsetOrigin === "default" && <p data-part="note">
      {t("roster.toolset.language", { name: data.projectSkill })}{data.missing?.includes(data.projectSkill) && ` · ${t("roster.resources.notInstalled")}`}
    </p>}
    <ResourceLists t={t} compact reload={reload} missing={data.missing} missingServers={data.missingServers}
      catalog={data} busy={busy} selected={input.selected} update={(selected) => update({ ...input, selected })}>
      <BridgeControls t={t} tools={data.bridgeTools} selected={input.bridge ?? []} busy={busy} update={bridge => update({ ...input, bridge })} />
    </ResourceLists>
  </details>;
}

function RoleWords({ t, input, busy, edit }: {
  readonly t: RosterTranslator; readonly input: RoleEdit; readonly busy: boolean; readonly edit: (body: RoleEdit) => void;
}) {
  return <div data-part="role-texts">
    {([["duties", ROLE_DUTIES_LIMIT], ["instructions", ROLE_INSTRUCTIONS_LIMIT]] as const).map(([field, limit]) => {
      const tooLong = input[field].trim().length > limit;
      return <label key={field} data-part="field">
        <span>{t(`roster.role.${field}`)}</span>
        <textarea value={input[field]} rows={3} disabled={busy} aria-invalid={tooLong}
          onChange={(event) => edit({ ...input, [field]: event.currentTarget.value })} />
        {tooLong && <small role="alert">{t("roster.role.tooLong", { limit })}</small>}
      </label>;
    })}
  </div>;
}
