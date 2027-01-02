import { ProjectPicker } from "./project-picker.tsx";
import { FirstProject } from "../pipeline/header-slot.tsx";
import { Workspace } from "../pipeline/workspace.tsx";
import { useWorkspaceGroups } from "../pipeline/workspace-groups.ts";
import type { PipelinePort } from "../pipeline/port.ts";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ownerDesk, type OwnerDesk } from "../owner/desk.ts";
import { OwnerPanel } from "../owner/owner-panel.tsx";
import { useOwnerStatus, type OwnerStatus } from "../owner/use-owner-status.ts";
import type { ConnectionInfo, OwnerPorts, PaneState, PaneStatus, RightPaneMode, ViewStatePort } from "../ports.ts";
import { ProjectsPane, useProjects } from "../projects/projects-pane.tsx";
import { RightTabs } from "../right-pane/panel.tsx";
import type { UseExecutorThread } from "../right-pane/ports.ts";
import type { RightPanePort } from "../right-pane/ports.ts";
import { confirmedAtLabel } from "../state/connection.ts";
import { ExecutorThreadContext } from "../s1/previous-thread.tsx";
import { browserScheduler, type Scheduler } from "../state/use-data.ts";
import { timeZoneOf, useUiValue, viewPersistenceOf, type UiStore } from "../state/view-state.ts";
import { DEFAULT_TIME_ZONE } from "../i18n/format.ts";
import { appStore } from "./app-store.ts";
import { BoardArea } from "./board-area.tsx";
import type { DataPorts } from "./data-ports.ts";
import { ProjectsSidebar, useWork } from "./projects-sidebar.tsx";
import { useSliceSlots, type SlicePorts } from "./slice-slots.tsx";
import { shellT, type ShellTranslator } from "./i18n.ts";
import { ShellLayout, type ScrollMemory } from "./layout.tsx";
import { useReturnRefresh } from "./refresh-control.tsx";
import { defaultPaneState, paneReducer, type PaneAction } from "./pane-state.ts";
import { browserViewStorage } from "./pane-storage.ts";
import { ROOT_TESTID, type PaneId, type ShellSlots } from "./slots.ts";

export interface ShellProps {
  readonly slots: ShellSlots;
  readonly status: Readonly<Record<PaneId, PaneStatus>>;
  /** null: nothing confirmed yet, so no link state is claimed. */
  readonly connection: ConnectionInfo | null;
  readonly t?: ShellTranslator;
  /** The saved layout; null or omitted: the user has not saved one. */
  readonly panes?: PaneState | null;
  readonly onPanesChange?: (panes: PaneState) => void;
  readonly scroll?: ScrollMemory;
  /** Default `limited`: right tabs are drawn inside the panel until the owner decides (ui-risks Р1). */
  readonly rightMode?: RightPaneMode;
  /** Projects are in the BB title bar. */
  readonly projectsInHost?: boolean | undefined;
  readonly formatTime?: (at: Date) => string;
  readonly now?: () => number;
  /** Zone of the banner's time; Europe/Madrid when omitted. */
  readonly timeZone?: string;
  /** Window width used for the first-open default; the window itself when omitted. */
  readonly viewportWidth?: number;
  /** The task the user picked; a narrow panel shows the right area for a new one and for a repeated press. */
  readonly selectedTaskId?: string | null;
  /** Number of presses on a task: pressing the chosen one again changes only this. */
  readonly picks?: number;
  /** Number of requests for the centre (a section tab, «Диагностика» from a step): a narrow panel brings it for a new one. */
  readonly centreAsked?: number;
}

const windowWidth = (): number | undefined => (typeof window === "undefined" ? undefined : window.innerWidth);

/** BB's handle for resizing its columns lies over the last 8 px of the panel (T1533): nothing of the window goes under it. */
const HOST_EDGE = `[data-testid="${ROOT_TESTID}"] { box-sizing: border-box; padding-right: 8px; }`;

/** One root container with three areas: projects, board, right panel. */
export function ImperiumShell(props: ShellProps) {
  const { slots, status, connection, t = shellT, panes, onPanesChange, scroll, rightMode = "limited", now = Date.now, timeZone = DEFAULT_TIME_ZONE, viewportWidth } = props;
  const formatTime = props.formatTime ?? ((at: Date) => confirmedAtLabel(at, now(), timeZone));
  const [own, setOwn] = useState(() => defaultPaneState(viewportWidth ?? windowWidth()));
  const pane = panes ?? own;
  const toggle = (type: PaneAction["type"]) => {
    const next = paneReducer(pane, { type });
    setOwn(next);
    onPanesChange?.(next);
  };
  return (<>
    <ShellLayout
      t={t}
      slots={slots}
      status={status}
      connection={connection}
      formatTime={formatTime}
      pane={pane}
      scroll={scroll}
      rightMode={rightMode}
      projectsInHost={props.projectsInHost}
      reveal={props.selectedTaskId ? `${props.picks ?? 0}:${props.selectedTaskId}` : null}
      asked={props.centreAsked}
      onToggleLeft={() => toggle("toggle-left")}
      onToggleRight={() => toggle("toggle-right")}
    />
    <style>{HOST_EDGE}</style>
  </>);
}

const APP_STATUS: Record<PaneId, PaneStatus> = { projects: { kind: "unconnected" }, board: { kind: "unconnected" }, right: { kind: "ready" } };

export interface AppProps {
  readonly pipeline?: PipelinePort;
  readonly store?: UiStore;
  /** The browser's own storage when omitted: `view.save/load` is registered by P3C-06. */
  readonly viewPort?: ViewStatePort;
  readonly now?: () => number;
  readonly scheduler?: Scheduler;
  /** `host`: BB owns the right tabs and the shell has no right area; `limited` (default): the shell draws them itself. */
  readonly rightMode?: RightPaneMode | undefined;
  /** Projects are in the BB title bar: no left column here, and every window chooses in the header. */
  readonly projectsInHost?: boolean | undefined;
  /** Reads of the right panel (P4-06b); without it the tabs say their source is not connected. */
  readonly rightPort?: RightPanePort | undefined;
  /** The owner's ports over the panel RPC (P4-01c); without them the shell says nothing about the owner. */
  readonly owner?: OwnerPorts | undefined;
  /** One per window: the header reads the same one. */
  readonly desk?: OwnerDesk;
  /** The data of the areas and the commands (P4-03b, P4-04b, P4-05b); without them the areas are not wired. */
  readonly data?: DataPorts | undefined;
  /** The header of slice S1 and «Агенты» (T1524). */
  readonly slice?: SlicePorts | undefined;
  /** BB's side of an executor's thread for the tab «Задача» (T1553). */
  readonly useThread?: UseExecutorThread | undefined;
}

/** The project list and the board over the ports; both areas draw their own loading, failure and emptiness. */
function useDataSlots(data: DataPorts | undefined, store: UiStore, now: (() => number) | undefined, details: RightPanePort | undefined): { readonly slots: ShellSlots; readonly status: Partial<Record<PaneId, PaneStatus>> } {
  const work = useWork(data?.board.work);
  if (data === undefined) return { slots: {}, status: {} };
  return {
    slots: { projects: <ProjectsPane campaign={data.campaign} store={store} port={data.projects} work={work} now={now} />, board: <BoardArea details={details} store={store} data={data} now={now} /> },
    status: { projects: { kind: "ready" }, board: { kind: "ready" } },
  };
}

/** In "lost" nothing changes in the store, yet the banner's time needs a date after midnight. */
function useMinuteRefresh(active: boolean, scheduler: Scheduler): void {
  const [, setMinute] = useState(0);
  useEffect(() => (active ? scheduler.every(60_000, () => setMinute((n) => n + 1)) : undefined), [active, scheduler]);
}

/** The owner's part of the shell: the session lives while the shell is mounted (D854). */
function useOwnerSlots(owner: OwnerPorts | undefined, desk: OwnerDesk): { readonly slots: ShellSlots; readonly status: Partial<Record<PaneId, PaneStatus>>; readonly waiting?: boolean; readonly setup?: boolean } {
  const session = owner?.session;
  useEffect(() => (session === undefined ? undefined : desk.connect(session)), [desk, session]);
  const status: OwnerStatus = useOwnerStatus(owner?.setup);
  if (owner === undefined) return { slots: {}, status: {} };
  const top = <OwnerPanel desk={desk} status={status} />;
  return { slots: { top }, status: {}, waiting: status.state === "unknown" };
}

function firstProjectAction(status: PaneStatus, bind: () => void) {
  if (status.kind === "empty") return { bind };
  return status.kind === "ready" ? {} : null;
}

/** Entry used by app.tsx: an area without its port is not wired, so nothing is claimed about its data. */
export function ImperiumApp({ pipeline, store = appStore, viewPort, now, scheduler = browserScheduler, rightMode = "limited", rightPort, owner, desk = ownerDesk, data, slice, useThread, projectsInHost = false }: AppProps) {
  const [persistence] = useState(() => {
    const port = viewPort ?? browserViewStorage();
    return port === undefined ? undefined : viewPersistenceOf(store, port);
  });
  useEffect(() => persistence?.connect(), [persistence]);
  const panes = useUiValue(store, (s) => s.view.panes);
  const connection = useUiValue(store, (s) => s.connection);
  const timeZone = useUiValue(store, (s) => timeZoneOf(s.view));
  const selectedTaskId = useUiValue(store, (s) => s.selectedTaskId);
  const picks = useSyncExternalStore(store.subscribe, store.picks, store.picks);
  const diagnosticsAsked = useUiValue(store, (s) => s.diagnosticsAsked);
  useMinuteRefresh(connection?.state === "lost", scheduler);
  const owned = useOwnerSlots(owner, desk);
  // The right tabs say themselves that their source is not connected, so their area is shown, not replaced.
  const wired = useDataSlots(data, store, now, rightMode === "host" ? rightPort : undefined);
  useReturnRefresh(data?.refresh);
  const project = useUiValue(store,s=>s.view.projectId);
  const groups = useWorkspaceGroups(data ? pipeline : undefined, store);
  const showPicker = projectsInHost || groups.canRefresh || groups.selected !== undefined;
  const projects = useProjects(showPicker ? data?.projects : undefined, store, false);
  const [binding, setBinding] = useState(false);
  const [detailsProject, openProjectDetails] = useState<string>();
  const detailsBinding = projects.data?.projects.find(({ projectId }) => projectId === detailsProject)
    ?.bindings.find(({ state }) => state === "active")?.bindingId;
  const first = projectsInHost ? firstProjectAction(projects.status, () => setBinding(true)) : null;
  const group = project === null ? groups.scope : undefined;
  const groupProblem = project === null ? groups.unavailableReason : undefined;
  const all = () => { if (store.selectProject(null)) groups.select(undefined); };
  const workspace = pipeline && <Workspace key={group ? "group:" + group.id : "project:" + (project ?? "")}
    port={pipeline} project={project} group={group} groupProblem={groupProblem} all={all} projects={data?.projects} useThread={useThread}
    openProjectDetails={showPicker && data?.projects.rules ? openProjectDetails : undefined} />;
  const slots = { ...wired.slots, ...(pipeline ? { single: wired.slots.board, board: workspace } : {}), ...owned.slots, ...(rightMode === "host" ? {} : { right: <RightTabs store={store} port={rightPort} steps={data?.steps} useThread={useThread} /> }) };
  const sliced = useSliceSlots(slots, { pipeline, owner, slice, data, store, waiting: owned.waiting === true });
  const content = showPicker && data ? { ...sliced.slots, headerEnd: <>
    <ProjectPicker store={store} port={data.projects} snapshot={projects} binding={binding} setBinding={setBinding}
      showDetails={detailsProject !== undefined} closeDetails={() => openProjectDetails(undefined)}
      groups={sliced.section === undefined || sliced.section === "board" ? groups : undefined}>
      <ProjectsSidebar key={detailsBinding ?? ""} detailsBinding={detailsBinding} campaign={data.campaign} store={store} port={data.projects} feed={data.board.work} />
    </ProjectPicker>
    {sliced.slots.headerEnd}
  </> } : sliced.slots;
  // The cards of the board open the previous thread of a returned task through it (D1212).
  return (
    <ExecutorThreadContext value={useThread}>
      <FirstProject.Provider value={first}>
      <ImperiumShell slots={content} projectsInHost={projectsInHost} status={{ ...APP_STATUS, ...wired.status, ...(pipeline ? { board: { kind: "ready" as const } } : {}), ...owned.status, ...sliced.status }} connection={connection} panes={panes} onPanesChange={store.setPanes} scroll={store} now={now} timeZone={timeZone} rightMode={rightMode} selectedTaskId={selectedTaskId} picks={picks} centreAsked={diagnosticsAsked + sliced.presses} />
      </FirstProject.Provider>
    </ExecutorThreadContext>
  );
}
