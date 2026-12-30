import { canReport } from "../kit/executor-model.tsx";
import { Emblem } from "./profile.tsx";
// The lists of the two tabs (P4-15): a row is a button, so the keyboard reaches it.
import type { AgentView, RoleView } from "../../core/application/view/roster-read.ts";
import { nameOf, type RosterTranslator } from "./text.ts";

export function RoleList({ t, roles, selected, onSelect }: {
  readonly t: RosterTranslator;
  readonly roles: readonly RoleView[];
  readonly selected: string | null;
  readonly onSelect: (roleId: string | null) => void;
}) {
  if (roles.length === 0) return <p>{t("roster.roles.empty")}</p>;
  return (
    <>
    <select data-part="compact" aria-label={t("roster.tab.roles")} value={selected ?? ""} onChange={(e) => onSelect(e.target.value || null)}>
      <option value="">{t("roster.role.new")}</option>
      {roles.map((role) => <option key={role.roleId} value={role.roleId}>{role.name} · {nameOf(t, "department", role.department)}</option>)}
    </select>
    <ul data-part="list">
      {roles.map((role) => {
        const open = role.roleId === selected;
        return (
          <li key={role.roleId}>
            <button type="button" aria-expanded={open} onClick={() => onSelect(open ? null : role.roleId)}>
              <Emblem department={role.department} /><b>{role.name}</b> <span data-part="muted">{nameOf(t, "department", role.department)}</span>
            </button>
            {open ? <p>{role.permissions.map((action) => nameOf(t, "right", action)).join(", ")}</p> : null}
          </li>
        );
      })}
    </ul>
    </>
  );
}

function stateOf(t: RosterTranslator, { archived, publishedRevId, revisions, current }: AgentView): string {
  const published = revisions.find((revision) => revision.id === publishedRevId);
  const draft = revisions[0]?.state === "draft" ? revisions[0] : undefined;
  return [
    ...(!archived && current && !canReport(current.model.providerId) ? [t("roster.model.blocked")] : []),
    ...(archived ? [t("roster.agent.archived")] : []),
    published === undefined ? t("roster.agent.unpublished") : t("roster.agent.published", { revNo: published.revNo }),
    ...(draft === undefined ? [] : [t("roster.agent.draft", { revNo: draft.revNo })]),
  ].join(" · ");
}

export function AgentList({ missing, dirty, t, agents, selected, onSelect }: {
  readonly t: RosterTranslator;
  readonly missing: boolean;
  readonly dirty: (id: string) => boolean;
  readonly agents: readonly AgentView[];
  readonly selected: string | null;
  readonly onSelect: (profileId: string) => void;
}) {
  if (agents.length === 0) return missing ? null : <p>{t("roster.agents.empty")}</p>;
  const list = (rows: readonly AgentView[]) => (
    <ul data-part="list">
      {rows.map((agent) => (
        <li key={agent.profileId}>
          <button type="button" data-draft={agent.revisions[0]?.state === "draft"} aria-current={agent.profileId === selected} onClick={() => onSelect(agent.profileId)}>
            <Emblem department={agent.department} /><b>{agent.name}</b> <span data-part="muted">{nameOf(t, "department", agent.department)} · {stateOf(t, agent)}{dirty(agent.profileId) && <strong> · {t("roster.unsaved")}</strong>}</span>
          </button>
        </li>
      ))}
    </ul>
  );
  const archive = agents.filter((one) => one.archived);
  return <>
    <select data-part="compact" aria-label={t("roster.tab.agents")} value={selected ?? ""} onChange={(event) => onSelect(event.target.value)}>
      <option value="" disabled>{t(missing ? "roster.agent.choose" : "roster.agent.new")}</option>
      {agents.map((one) => <option key={one.profileId} value={one.profileId}>{one.name} · {one.archived ? t("roster.agent.archived") : nameOf(t, "department", one.department)}{dirty(one.profileId) ? " · " + t("roster.unsaved") : ""}</option>)}
    </select>
    {list(agents.filter((one) => !one.archived))}
    {archive.length > 0 && <details data-part="archive"><summary>{t("roster.archive", { count: archive.length })}</summary>{list(archive)}</details>}
  </>;
}
