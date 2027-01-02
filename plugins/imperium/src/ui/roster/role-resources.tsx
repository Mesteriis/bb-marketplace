import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { ROLE_SERVER_LIMIT, ROLE_SKILL_LIMIT, sameServer, serverKey, type ResourceServer, type ResourceSkill, type RoleResources as Catalog, type RoleSelection, type ServerPair } from "../../core/domain/role-resources.ts";
import { ROLE_CODE_GRAPH } from "../../core/domain/role-toolset-defaults.ts";
import type { ProjectsSnapshot, RoleResourcesChange, RosterPort } from "../ports.ts";
import { useRead } from "../state/use-read.ts";
import { Action, Check, Choice, ReadFailed, Report, TextField, type Option } from "./fields.tsx";
import { rosterCommandsOf } from "./roster-commands.ts";
import type { RosterTranslator } from "./text.ts";

export const OpenAgentPlugins = createContext<ComponentType<{ label: string }> | undefined>(undefined);

interface Props {
  readonly t: RosterTranslator;
  readonly port: RosterPort;
  readonly roleId: string;
  readonly roleName?: string | undefined;
  readonly linked?: ProjectsSnapshot | undefined;
}

export function localProjects(linked?: ProjectsSnapshot): Option[] {
  const local = linked?.nodes.find((node) => node.local)?.nodeId;
  return (linked?.projects ?? []).flatMap((project) => project.bindings
    .filter((row) => row.nodeId === local && row.state === "active" && row.refState === "ok")
    .map((row) => ({ value: row.bbProjectId, label: project.name })));
}

const matches = (label: string, search: string): boolean => label.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase());
export const serverName = (server: ServerPair): string => sameServer(server, ROLE_CODE_GRAPH) ? "Граф кода Империума" : `${server.pluginId} · ${server.serverId}`;

interface ResourceOption extends Option {
  readonly detail: string;
  readonly disabled?: boolean;
}

interface ListProps {
  readonly limit: number;
  readonly actions?: ReactNode;
  readonly label: string;
  readonly searchLabel: string;
  readonly empty: string;
  readonly choices: readonly ResourceOption[];
  readonly chosen: readonly (Option & { detail?: string })[];
  readonly busy: boolean;
  readonly t: RosterTranslator;
  readonly add: (value: string) => void;
  readonly remove: (value: string) => void;
  readonly compact?: boolean;
  readonly missing?: readonly string[];
}

export function ResourceList({ label, searchLabel, empty, choices, chosen, busy, t, add, remove, compact = false, missing, limit, actions }: ListProps) {
  const [query, search] = useState("");
  const typed = query.trim() !== "";
  const found = compact && !typed ? [] : choices.filter((item) => (matches(item.label, query) || matches(item.detail, query)) && !chosen.some((selected) => selected.value === item.value));
  const shown = compact ? found.slice(0, 12) : found;
  return <fieldset>
    <legend>{label} <small>{t("roster.resources.picked", { count: chosen.length })}</small></legend>
    {actions}
    {chosen.length > 0 && <ul data-part="resource-chosen">
      {chosen.map(({ value, label, detail }) => <li key={value}>
        <Action off={busy} onClick={() => remove(value)}>{t("roster.resources.remove", { name: label })}</Action>
        <small>{missing?.includes(value) ? t("roster.resources.notInstalled") : choices.find((item) => item.value === value)?.detail ?? detail ?? t("roster.resources.unavailable")}</small>
      </li>)}
    </ul>}
    <div onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}>
      <TextField label={searchLabel} value={query} onChange={search} />
    </div>
    {found.length === 0 && (typed || choices.length === 0) && <p data-part="muted">{typed ? t("roster.resources.noMatches") : empty}</p>}
    {shown.length > 0 && <div data-part="resource-options">
      {shown.map((item) => <div key={item.value}>
        <Check label={item.label} checked={false} disabled={busy || item.disabled === true || chosen.length >= limit}
          onChange={() => add(item.value)} />
        <small>{item.detail}</small>
      </div>)}
    </div>}
    {shown.length < found.length && <small role="status">{t("roster.resources.refineSearch", { count: found.length })}</small>}
  </fieldset>;
}

function skillSource({ scope, pluginId, providers }: ResourceSkill, t: RosterTranslator): string {
  if (pluginId !== null || scope === "plugin") return t("roster.resources.sourcePlugin", { name: pluginId ?? "BB" });
  if (scope.startsWith("provider-")) {
    const source = providers?.map(name => name === "claude-code" ? "Claude" : name === "codex" ? "Codex" : name).join(", ");
    const name = source || t("roster.resources.provider");
    return t(scope === "provider-project" ? "roster.resources.sourceProviderProject" : "roster.resources.sourceProvider", { name });
  }
  if (scope.endsWith("-project")) return t("roster.resources.sourceProject");
  return t("roster.resources.sourceBb");
}

function skillOptions(skills: readonly ResourceSkill[], t: RosterTranslator): ResourceOption[] {
  return skills.map((skill) => ({ value: skill.name, label: skill.name, detail: skillSource(skill, t) }));
}

function serverOptions(servers: readonly ResourceServer[], t: RosterTranslator): ResourceOption[] {
  return servers.map((item) => ({
    value: serverKey(item), label: serverName(item), detail: t(item.selectable ? `roster.resources.server.${item.state}`
      : item.state === "idle" || item.state === "ready" ? "roster.resources.unavailable" : `roster.resources.server.${item.state}`),
    disabled: !item.selectable,
  }));
}

export function ResourceLists({ t, catalog, selected, busy, update, compact, missing, missingServers, reload, children }: {
  readonly t: RosterTranslator; readonly catalog: Catalog; readonly selected: RoleSelection; readonly busy: boolean;
  readonly update: (selected: RoleSelection) => void;
  readonly compact?: boolean;
  readonly missing?: readonly string[];
  readonly missingServers?: readonly string[];
  readonly reload?: () => void;
  readonly children?: ReactNode;
}) {
  const Open = useContext(OpenAgentPlugins);
  const addServer = (value: string) => {
    const row = catalog.servers.find((item) => serverKey(item) === value);
    if (row?.selectable) update({ ...selected, servers: [...selected.servers, { pluginId: row.pluginId, serverId: row.serverId }] });
  };
  return <div data-part="resource-lists">
    <ResourceList t={t} busy={busy} compact={compact} missing={missing} limit={ROLE_SKILL_LIMIT}
      actions={reload && <div data-part="role-catalog-actions">
        <Action off={busy} onClick={reload}>{t("roster.resources.refresh")}</Action>
        <a data-part="role-skills-link" href="/plugins/skill-library/library">{t("roster.resources.openSkills")}</a>
      </div>}
      label={t("roster.resources.skills")} searchLabel={t("roster.resources.findSkill")}
      empty={t("roster.resources.noSkills")} choices={skillOptions(catalog.skills, t)}
      chosen={selected.skills.map((name) => ({ value: name, label: name }))}
      add={(name) => update({ ...selected, skills: [...selected.skills, name] })}
      remove={(name) => update({ ...selected, skills: selected.skills.filter((item) => item !== name) })} />
    <div>
      <ResourceList t={t} busy={busy} compact={compact} missing={missingServers} limit={ROLE_SERVER_LIMIT}
        label={t("roster.resources.servers")} searchLabel={t("roster.resources.findServer")}
        empty={t(catalog.serversAvailable ? "roster.resources.noServers" : "roster.resources.noAgentPlugins")}
        choices={serverOptions(catalog.servers, t)}
        chosen={selected.servers.map((item) => ({ value: serverKey(item), label: serverName(item) }))}
        add={addServer} remove={(key) => update({ ...selected, servers: selected.servers.filter((item) => serverKey(item) !== key) })} />
      {Open && catalog.servers.some((item) => item.state === "needs-auth")
        && <Open label={t("roster.resources.openAgentPlugins")} />}
    </div>
    {children}
  </div>;
}

export function sameSelection(a: RoleSelection, b: RoleSelection): boolean {
  return a.skills.length === b.skills.length && a.servers.length === b.servers.length &&
    a.skills.every((name) => b.skills.includes(name)) && a.servers.every((item) => b.servers.some((old) => sameServer(item, old)));
}

function useRoleSelection(port: RosterPort, roleId: string, projectId: string) {
  const [draft, setDraft] = useState<RoleResourcesChange>();
  const [accepted, setAccepted] = useState<{ selected: RoleSelection; beforeRead: Catalog | undefined }>();
  const commands = rosterCommandsOf(port);
  const slot = `resources:${roleId}`;
  const result = useSyncExternalStore(commands.subscribe, () => commands.state().outcomes.get(slot));
  const read = useRead(async () => ({ ...await port.roleResources!(roleId, projectId || undefined) }), "", projectId);
  const { data: catalog, load } = read;
  const handled = useRef(result);
  useLayoutEffect(() => {
    if (result === handled.current) return;
    handled.current = result;
    if (result?.kind !== "saved") return;
    const { skills, servers } = result.body as RoleResourcesChange;
    // Подтверждённое командой сразу становится основой новой правки, даже пока каталог перечитывается.
    setAccepted({ selected: { skills, servers }, beforeRead: catalog });
    setDraft(undefined);
    load();
  }, [result, catalog, load]);

  useEffect(() => {
    if (catalog === undefined) return;
    const previous = commands.state().outcomes.get(slot);
    if (previous?.kind !== "refused") return;
    commands.forget(slot);
    if (previous.refusal.code === "settings_changed") setDraft(undefined);
  }, [catalog, commands, slot]);

  const selected = accepted && accepted.beforeRead === catalog ? accepted.selected : catalog?.selected;
  const editing = draft ?? (selected && { roleId, expected: selected, ...selected });
  const update = (next: RoleSelection, expected: RoleSelection) => {
    if (result?.kind === "saved") commands.forget(slot);
    setDraft({ roleId, expected, ...next });
  };
  const send = () => {
    if (!draft) return;
    commands.send(slot, draft, (input, id) => port.setRoleResources!(input, id));
  };
  return { read, editing, update, send, result };
}

function RoleResourcesEditor({ t, port, roleId, linked }: Props) {
  const [projectId, setProject] = useState("");
  const { read, editing, update, send, result } = useRoleSelection(port, roleId, projectId);
  const { data: catalog, load } = read;
  const busy = result?.kind === "sending";
  return <>
    <Choice t={t} label={t("roster.resources.project")} empty={t("roster.resources.chooseProject")}
      value={projectId} options={localProjects(linked)} onChange={setProject} />
    {read.failed && <ReadFailed t={t} text={t("roster.resources.failed")} retry={load} />}
    {!catalog && !read.failed && <p role="status">{t("common.loading")}</p>}
    {catalog && editing && <>
      <ResourceLists t={t} catalog={catalog} selected={editing} busy={busy} update={(next) => update(next, editing.expected)} />
      <div data-part="buttons">
        <Action off={busy || read.failed || sameSelection(editing, editing.expected)} onClick={send}>{t("roster.resources.save")}</Action>
      </div>
    </>}
    <Report t={t} outcome={result} />
  </>;
}

export function RoleResources({ t, port, roleId, roleName, linked }: Props) {
  const [open, setOpen] = useState(false);
  if (!port.roleResources || !port.setRoleResources) return null;
  return <details data-part="role-resources" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{t("roster.resources.title")}</summary>
    <p data-part="note">{t("roster.resources.notice")}</p>
    {roleId === "" ? <p>{t("roster.resources.chooseRole")}</p> : <>
      <p>{t("roster.resources.role", { name: roleName ?? roleId })}</p>
      {open && <RoleResourcesEditor key={roleId} t={t} port={port} roleId={roleId} linked={linked} />}
    </>}
  </details>;
}
