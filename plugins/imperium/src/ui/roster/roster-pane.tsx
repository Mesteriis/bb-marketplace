// The section «Агенты» (P4-15): two tabs, «Профили» and «Роли», the list on the left and the form on the right. The
// shell mounts it and gives it the port in the second step. Opening, tabs and rows only read.
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import type { RosterOptions } from "../../core/application/view/roster-read.ts";
import type { BoardPort, ProjectsPort, RosterPort } from "../ports.ts";
import { useRead } from "../state/use-read.ts";
import { useUiValue, type UiStore } from "../state/view-state.ts";
import { canReport } from "../kit/executor-model.tsx";
import { connected, modelOf, type Sources } from "./agent-fields.tsx";
import { ArchiveAction } from "./archive-action.tsx";
import { useRosterEdits } from "./edits.tsx";
import { AgentForm } from "./agent-form.tsx";
import { DraftForm } from "./draft-form.tsx";
import { ReadFailed } from "./fields.tsx";
import { AgentList, RoleList } from "./lists.tsx";
import { PublishPanel } from "./publish-panel.tsx";
import { ActiveRoleTrial } from "./profile-trial.tsx";
import { RoleEditor } from "./role-editor.tsx";
import { RoleForm } from "./role-form.tsx";
import { rosterCommandsOf } from "./roster-commands.ts";
import { rosterT, type RosterTranslator } from "./text.ts";

import { placeOf } from "../board/lanes.ts";
import { Profile } from "./profile.tsx";
import { STYLE } from "./roster-style.ts";

const TABS = ["agents", "roles"] as const;
type Tab = (typeof TABS)[number];

function Tabs({ t, tab, onTab }: { readonly t: RosterTranslator; readonly tab: Tab; readonly onTab: (tab: Tab) => void }) {
  const list = useRef<HTMLDivElement>(null);
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = tab === "roles" ? "agents" : "roles";
    onTab(next);
    list.current!.querySelectorAll("button")[TABS.indexOf(next)]!.focus();
  };
  return (
    <div role="tablist" aria-label={t("roster.title")} ref={list} onKeyDown={onKey}>
      {TABS.map((one) => (
        <button key={one} type="button" role="tab" aria-selected={one === tab} tabIndex={one === tab ? 0 : -1} onClick={() => onTab(one)}>
          {t(`roster.tab.${one}`)}
        </button>
      ))}
    </div>
  );
}

/** The projects list names the nodes and projects of a confirmation; without it they keep their identifiers. */
function useRoster(board: BoardPort | undefined, store: UiStore, port: RosterPort, projects: Pick<ProjectsPort, "list"> | undefined) {
  const commands = rosterCommandsOf(port);
  const answered = useSyncExternalStore(commands.subscribe, () => commands.state().answered);
  const revision = useUiValue(store, (s) => `${s.revision}:${s.reconnects}`);
  const key = `${revision}:${answered}`;
  const edits = useRosterEdits(port);
  const agents = useRead(() => port.agents(), key);
  const { selected, setSelected } = edits;
  useEffect(() => {
    if (!agents.data || selected !== undefined) return;
    setSelected(agents.data.find((agent) => !agent.archived)?.profileId ?? null);
  }, [agents.data, selected, setSelected]);
  return {
    edits,
    board: useRead(board ? () => board.load() : undefined, revision),
    options: useRead(() => port.options(), revision),
    roles: useRead(() => port.roles(), key),
    agents,
    models: useRead(() => port.models(), key),
    linked: useRead(projects === undefined ? undefined : () => projects.list(), revision),
  };
}
type Roster = ReturnType<typeof useRoster>;

interface TabProps {
  readonly t: RosterTranslator;
  readonly port: RosterPort;
  readonly options: RosterOptions;
  readonly roster: Roster;
}

function RolesTab({ t, port, options, roster }: TabProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const form = useRef<HTMLDivElement>(null);
  const { data, failed, load } = roster.roles;
  const create = () => {
    setSelected(null);
    queueMicrotask(() => form.current?.querySelector("input")?.focus());
  };
  return (
    <div data-part="columns">
      <button data-part="new" type="button" onClick={create}>{t("roster.role.new")}</button>
      <div data-part="side">
        {failed ? <ReadFailed t={t} text={t("roster.roles.failed")} retry={load} /> : null}
        {data === undefined && !failed ? <p role="status">{t("common.loading")}</p> : null}
        {data === null ? <p role="status">{t("roster.unconnected")}</p> : null}
        {data ? <RoleList t={t} roles={data} selected={selected} onSelect={setSelected} /> : null}
        <ActiveRoleTrial t={t} port={port} roles={data} />
      </div>
      <div ref={form} data-part="main">
        {selected !== null && port.roleDetails && port.saveRole
          ? <RoleEditor key={selected} t={t} port={port} roleId={selected} linked={roster.linked.data} onCopy={setSelected} models={roster.models.data}
              fallbackModel={modelOf(roster.models.data, roster.edits.agent.value?.model ?? "")} />
          : <RoleForm edit={roster.edits.role} t={t} port={port} options={options} />}
      </div>
    </div>
  );
}

/** A read that failed gives nothing: what was read before stays only for the list. */
const sourcesOf = ({ roles, models }: Roster): Sources => ({ roles: roles.failed ? null : roles.data, models: models.failed ? null : models.data });

function AgentsTab({ t, port, options, roster }: TabProps) {
  const { selected, setSelected, profile } = roster.edits;
  const { data, failed, load } = roster.agents;
  const sources = sourcesOf(roster);
  const first = data?.find((one) => !one.archived);
  const agent = selected === undefined ? first : data?.find((one) => one.profileId === selected);
  const blocked = !agent?.archived && agent?.current && !canReport(agent.current.model.providerId);
  const missing = selected != null && !agent;
  const pending = selected != null ? profile(selected) : undefined;
  const discard = pending?.value && (
    <div data-part="buttons">
      <strong>{t("roster.unsaved")}</strong>
      <button type="button" onClick={() => {
        pending.update(undefined);
        rosterCommandsOf(port).forget("draft:" + selected);
      }}>{t("common.cancel")}</button>
    </div>
  );
  const { data: snapshot, failed: unavailable } = roster.board;
  const work = !agent || unavailable || snapshot?.notice?.totalTasks != null || snapshot?.notice?.corruptTasks ? 0
    : snapshot?.tasks.filter((task) => task.assignee?.profileId === agent.profileId && placeOf(task) === "active").length ?? 0;
  const editor = useRef<HTMLDivElement>(null);
  const create = () => {
    setSelected(null);
    queueMicrotask(() => editor.current?.querySelector("input")?.focus());
  };
  if (!data) return failed ? <ReadFailed t={t} text={t("roster.agents.failed")} retry={load} /> : <p role="status">{t("common.loading")}</p>;
  return (
    <div data-part="columns">
      <button type="button" data-part="new" onClick={create}>{t("roster.agent.new")}</button>
      <div data-part="side">
        {failed && <ReadFailed t={t} text={t("roster.agents.failed")} retry={load} />}
        <AgentList missing={missing} dirty={(id) => !!profile(id).value} t={t} agents={data} selected={agent?.profileId ?? null} onSelect={setSelected} />
      </div>
      <div data-part="main" ref={editor}>
        {roster.models.failed && <ReadFailed t={t} text={t("roster.modelsFailed")} retry={roster.models.load} />}
        {roster.roles.failed && <ReadFailed t={t} text={t("roster.roles.failed")} retry={roster.roles.load} />}
        {missing ? (
          <section><p role="status">{t("roster.agent.gone")}</p>{discard}</section>
        ) : agent === undefined ? <AgentForm edit={roster.edits.agent} t={t} port={port} options={options} sources={sources} linked={roster.linked.data} cancel={first ? () => setSelected(first.profileId) : undefined} /> : (
          <section key={agent.profileId}>
            <Profile t={t} agent={agent} work={work} nodes={roster.linked.data?.nodes} />
            {blocked && <p role="alert"><strong>{t("roster.model.blocked")}</strong> · {t("roster.model.choose")}</p>}
            {agent.archived ? discard : (
              <DraftForm edit={profile(agent.profileId)} t={t} port={port} options={options} sources={sources} linked={roster.linked.data} agent={agent} publish={(clean) =>
                  <PublishPanel t={t} port={port} names={{ options, nodes: roster.linked.data?.nodes, projects: roster.linked.data?.projects }} agent={agent} ready={clean && !blocked && !failed && connected(sources)} />} />
            )}
            {agent.revisions.length > 1 && <details><summary>{t("roster.versions")}</summary>
              {agent.revisions.map((rev) => <p key={rev.id}>{t(rev.state === "draft" ? "roster.agent.draft" : "roster.agent.published", { revNo: rev.revNo })}</p>)}
            </details>}
            <ArchiveAction agent={agent} port={port} t={t} failed={failed} />
          </section>
        )}
      </div>
    </div>
  );
}

export function RosterPane({ request, board, store, port, projects, t = rosterT }: {
  readonly request?: { kind: "agent"; profileId: string } | { kind: "agents" } | undefined;
  readonly board?: BoardPort | undefined;
  readonly store: UiStore;
  readonly port: RosterPort;
  readonly projects?: Pick<ProjectsPort, "list"> | undefined;
  readonly t?: RosterTranslator;
}) {
  const [tab, setTab] = useState<Tab>("agents");
  const roster = useRoster(board, store, port, projects);
  const { data: options, failed, load } = roster.options;
  const root = useRef<HTMLDivElement>(null);
  const { setSelected, selected } = roster.edits;
  const pendingFocus = useRef(request);
  useEffect(() => {
    if (!request) return;
    pendingFocus.current = request;
    setTab("agents");
    if (request.kind === "agent") setSelected(request.profileId);
    else root.current?.querySelector<HTMLElement>('[role="tab"]')?.focus();
  }, [request, setSelected]);
  useEffect(() => {
    if (pendingFocus.current?.kind !== "agent" || pendingFocus.current.profileId !== selected || tab !== "agents") return;
    const field = root.current?.querySelector<HTMLSelectElement>('[data-part="sources"] label:last-child select:enabled');
    if (!field) return;
    pendingFocus.current = undefined;
    field.focus();
  }, [selected, tab, request, options, roster.agents.data, roster.models.data]);
  const Content = tab === "roles" ? RolesTab : AgentsTab;
  return (
    <div ref={root} data-part="roster">
      <style>{STYLE}</style>
      <Tabs t={t} tab={tab} onTab={setTab} />
      {failed && <ReadFailed t={t} text={t("roster.options.failed")} retry={load} />}
      {options === undefined
        ? !failed && <p role="status">{t("common.loading")}</p>
        : <Content t={t} port={port} options={options} roster={roster} />}
    </div>
  );
}
