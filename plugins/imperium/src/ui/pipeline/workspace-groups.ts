import { useCallback, useEffect, useRef, useState } from "react";
import { groupWords as t } from "../i18n/ru/pipeline.ts";
import { useUiValue, type UiStore } from "../state/view-state.ts";
import type { PipelinePort, ProjectGroup, WorkspaceGroups } from "./port.ts";

type Selected = Pick<ProjectGroup, "id" | "name">;
const SELECTION = "pipeline.group";
const SEEN = "imperium.groups.seen";
const noProjects: readonly string[] = [];
const unavailable: WorkspaceGroups = { available: false, installed: true, groups: [] };

function wasSeen() {
  try { return localStorage.getItem(SEEN) === "1"; }
  catch { return false; }
}

function rememberSeen() {
  try { localStorage.setItem(SEEN, "1"); }
  catch { /* Список остаётся доступен в текущем окне. */ }
}

function savedGroup(fields: readonly string[] | undefined): Selected | undefined {
  const [id, name] = fields ?? [];
  return id && name ? { id, name } : undefined;
}

function reason(value: WorkspaceGroups | undefined, group: ProjectGroup | undefined) {
  if (value === undefined) return t.loading;
  if (!value.available) return t.unavailable;
  if (group === undefined) return t.missing;
  if (group.archivedAt !== null) return t.archived;
  return undefined;
}

function scopeOf(selected: Selected | undefined, group: ProjectGroup | undefined, problem: string | undefined) {
  if (selected === undefined) return undefined;
  if (group && !problem) return group;
  return { ...selected, name: group?.name ?? selected.name, archivedAt: group?.archivedAt ?? null, projectIds: noProjects };
}

export function useWorkspaceGroups(port: PipelinePort | undefined, store: UiStore) {
  const [value, setValue] = useState<WorkspaceGroups>();
  const [seen, setSeen] = useState(wasSeen);
  const saved = useUiValue(store, (state) => state.view.filters[SELECTION]);
  const selected = port === undefined ? undefined : savedGroup(saved);
  const select = (group?: Selected) => store.setFilter(SELECTION, group ? [group.id, group.name.slice(0, 200)] : []);
  const request = useRef(0);
  const refresh = useCallback(async () => {
    if (!port?.groups) return;
    const id = ++request.current;
    const next = await port.groups().catch(() => unavailable);
    if (id !== request.current) return;
    if (next.available) {
      setSeen(true);
      rememberSeen();
    }
    setValue(next);
  }, [port]);
  useEffect(() => {
    void refresh();
    return () => { request.current++; };
  }, [refresh]);
  const groups = value?.groups ?? [];
  const group = groups.find(({ id }) => id === selected?.id);
  const unavailableReason = selected && reason(value, group);
  const hasWorkspaces = seen || value?.available === true || value?.installed === true;
  return {
    scope: scopeOf(selected, group, unavailableReason),
    unavailableReason,
    selected: group ?? selected,
    options: groups.filter(({ archivedAt }) => archivedAt === null),
    canRefresh: !!port?.groups && (hasWorkspaces || value === undefined),
    failed: value?.available === false && hasWorkspaces,
    select,
    refresh,
  };
}

export type WorkspaceGroupPicker = ReturnType<typeof useWorkspaceGroups>;
