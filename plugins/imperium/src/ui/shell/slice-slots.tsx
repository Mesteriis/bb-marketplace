import { BoardActive } from "../pipeline/header-slot.tsx";
import { RunCreation } from "../pipeline/workspace.tsx";
import { CreateButton } from "../board/create-button.tsx";
import type { PipelinePort } from "../pipeline/port.ts";
import { Pipelines, type LeaveGuard } from "../pipelines/list.tsx";
import { words } from "../i18n/ru/pipeline.ts";
// The inner line of the shell (screens.md T059) with the sections of the centre and the header of slice S1, «Агенты»
// beside the board (T1524) and «Диагностика» (T1531). BB's title bar is one row, so the header of the slice is drawn here.
import { useId, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { boardT } from "../board/card.tsx";
import { DiagnosticsSection } from "../diagnostics/section.tsx";
import { BackupSettings } from "../owner/backup-settings.tsx";
import { CodeGraphSection } from "../settings/code-graph-section.tsx";
import { ConfirmSettings } from "../owner/confirm-settings.tsx";
import type { OwnerPorts, NodePort, PaneStatus, RosterPort, S1Port, SafetyPort } from "../ports.ts";
import { RosterPane } from "../roster/roster-pane.tsx";
import { HeaderStatus } from "../s1/header-status.tsx";
import { ExecutorLink, type ExecutorTarget } from "../s1/executor-advice.tsx";
import { HeldLaunches } from "../s1/held-launches.tsx";
import { DispatcherNotice } from "../diagnostics/dispatcher-notice.tsx";
import { useRead } from "../state/use-read.ts";
import { timeZoneOf, useUiValue, type UiStore } from "../state/view-state.ts";
import type { DataPorts } from "./data-ports.ts";
import { FirstAction } from "./project-picker.tsx";
import { RefreshControl } from "./refresh-control.tsx";
import { shellT } from "./i18n.ts";
import { SECTION_TITLE, SectionTabs, type Section } from "./section-tabs.tsx";
import type { PaneId, ShellSlots } from "./slots.ts";

export interface SlicePorts {
  readonly header: S1Port;
  readonly safety: SafetyPort;
  readonly roster: RosterPort;
  readonly node: NodePort;
}

const STYLE = `
[data-pane=board]:has([data-part=section]:not([hidden]) [data-testid=board]) [data-part=heading]:not(:has([data-part=hint])) { padding:0; }
[data-pane=board]:has([data-part=section]:not([hidden]) [data-testid=board]) [data-part=heading] h2 {
  position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%);
}

/* A tall header scrolls in itself and leaves the areas below; its windows are fixed to the screen and are not cut. */
[data-part="slice-line"] { flex: 1000 1 460px; min-width: 0; display: flex; flex-wrap: wrap; align-items: flex-start; gap: 6px 16px; max-height: min(40vh, 260px); overflow-y: auto; }
[data-part="slice-line"] [data-part="sections"] { display: flex; flex-wrap: wrap; gap: 4px; }
[data-part="slice-line"] [role="tab"] { min-height: 28px; padding: 3px 10px; font: 13px system-ui; color: var(--muted-foreground); background: transparent; border: 1px solid transparent; border-radius: .6em; cursor: pointer; }
[data-part="slice-line"] [role="tab"][aria-selected="true"] { background: var(--muted); color: var(--foreground); font-weight: 600; }
[data-part="settings"] [data-part="s1-header"] { justify-content: flex-start; font-size: inherit; min-width: 0; overflow-wrap: anywhere; }
[data-part="section"] { height: 100%; }
`;

export interface SliceOptions {
  readonly pipeline?: PipelinePort;
  readonly owner?: OwnerPorts | undefined;
  readonly slice: SlicePorts | undefined;
  readonly data: DataPorts | undefined;
  readonly store: UiStore;
  /** Wait for the first owner status read. */
  readonly waiting: boolean;
}

interface SliceSlots {
  readonly slots: ShellSlots;
  readonly status: Partial<Record<PaneId, PaneStatus>>;
  /** Presses on a section tab: a narrow panel brings the centre for each (D1143). */
  readonly presses: number;
  readonly section?: Section;
}

/**
 * A step on a card or in the right panel, or the hold's line in the header, asks for «Диагностика» (D1123): each ask
 * opens it once. A narrow panel brings the centre for it in the shell.
 */
function useAskedDiagnostics(store: UiStore, line: RefObject<HTMLDivElement | null>, show: (section: Section) => void): void {
  const asked = useUiValue(store, (s) => s.diagnosticsAsked);
  const answered = useRef(asked);
  useEffect(() => {
    if (answered.current === asked) return;
    answered.current = asked;
    show("diagnostics");
    line.current?.querySelector<HTMLElement>('[role="tab"]:last-child')?.focus();
  }, [asked]);
}

interface Sections {
  readonly creation: number;
  readonly beforeLeave: LeaveGuard;
  readonly pipeline?: PipelinePort;
  readonly target: ExecutorTarget | undefined;
  readonly navigate: (target: ExecutorTarget) => void;
  readonly launch: RefObject<HTMLDetailsElement | null>;
  readonly group: string;
  readonly actions: DataPorts["actions"] | undefined;
  readonly boardPort: DataPorts["board"] | undefined;
  readonly owner?: OwnerPorts | undefined;
  readonly slice: SlicePorts;
  readonly store: UiStore;
  readonly projects: DataPorts["projects"] | undefined;
  readonly projectId: string | null;
  /** The task of the selected card, for the words of the header. */
  readonly task: ((taskId: string) => Promise<unknown>) | undefined;
  readonly line: RefObject<HTMLDivElement | null>;
  readonly section: Section;
  /** «Агенты» has been on screen: it stays mounted. */
  readonly visited: boolean;
  /** «Диагностика», drawn only while chosen. */
  readonly view: ReactNode;
  /** The last read of the diagnostics: the launches left after a restart are said over the board (D1186). */
  readonly diagnostics: unknown;
  readonly open: (section: Section) => void;
  readonly press: () => void;
}

/** The switch of sections and the header over the centre. Plain functions, not components: nothing is remounted. */
function withSections(slots: ShellSlots, { creation, beforeLeave, pipeline, target, navigate, launch, group, actions, boardPort, owner, slice, store, projects, projectId, task, line, section, visited, view, diagnostics, open, press }: Sections): ShellSlots {
  const headerEnd = (
    <div data-part="slice-line" ref={line}>
      <style>{STYLE}</style>
      <SectionTabs pipelines={!!pipeline} t={shellT} section={section} onSection={open} onPress={press} />
    </div>
  );
  const board = (
    <>
      {section === "board" || section === "pipelines" ? <DispatcherNotice diagnostics={diagnostics} /> : null}
      <div data-part="section" hidden={section !== "board"}>
        <HeldLaunches safety={slice.safety} diagnostics={diagnostics} />
        <RunCreation.Provider value={creation}><ExecutorLink.Provider value={navigate}><BoardActive.Provider value={section==="board"}>{slots.board}</BoardActive.Provider></ExecutorLink.Provider></RunCreation.Provider>
      </div>
      {pipeline && slots.single && <div data-part="section" hidden={section!=="single"}>
        <ExecutorLink.Provider value={navigate}>
          {actions && <CreateButton store={store} actions={actions} label={words.task}/>}
          {slots.single}
        </ExecutorLink.Provider>
      </div>}
      {pipeline && <div data-part="section" hidden={section !== "pipelines"}><Pipelines beforeLeave={beforeLeave} active={section==="pipelines"} port={pipeline} roster={slice.roster}/></div>}
      {visited ? <div data-part="section" hidden={section !== "agents"}><RosterPane request={target?.kind === "launch" ? undefined : target} board={boardPort} store={store} port={slice.roster} projects={projects} /></div> : null}
      <div data-part="settings" hidden={section !== "diagnostics"}>
        {section === "diagnostics" && owner && <ConfirmSettings group={group} port={owner.confirm} session={owner.session} />}
        {section === "diagnostics" && owner?.backup && <BackupSettings group={group} port={owner.backup} />}
        {section === "diagnostics" && projects?.codeGraph &&
          <CodeGraphSection projectId={projectId} projects={projects} port={projects.codeGraph} group={group}/>}
        <details ref={launch} name={group} data-part="launch-controls"><summary>{boardT("board.confirm.launch")}</summary>
          <HeaderStatus bind={projects && actions && <FirstAction store={store} port={projects} actions={actions} />} store={store} port={slice.header} projects={projects} task={task} safety={slice.safety} onDiagnostics={store.askDiagnostics} />
        </details>
        {section === "diagnostics" && <details key={store.get().diagnosticsAsked} open={store.get().diagnosticsAsked > 0}><summary>{shellT(SECTION_TITLE.diagnostics)}</summary>{view}</details>}
      </div>
    </>
  );
  return { ...slots, headerEnd, board, boardHeading: section==="single"?words.single:section==="pipelines"?words.pipelines: section === "diagnostics" ? boardT("board.settings") : shellT(SECTION_TITLE[section]) };
}

/** The slots with the slice mounted over what is already wired; without its ports they stay as they are. */
export function useSliceSlots(slots: ShellSlots, { pipeline, owner, slice, data, store, waiting }: SliceOptions): SliceSlots {
  const beforeLeave: LeaveGuard = useRef(null);
  const group = useId();
  const [target, setTarget] = useState<ExecutorTarget>();
  const launch = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (target?.kind !== "launch" || !launch.current) return;
    launch.current.open = true;
    launch.current.querySelector("summary")?.focus();
    launch.current.scrollIntoView?.({ block: "start" });
  }, [target]);
  const [chosen, setChosen] = useState<Section | null>(null);
  const [presses, setPresses] = useState(0);
  // «Агенты» is mounted on the first visit and stays, so its drafts live through a switch.
  const [visited, setVisited] = useState(false);
  const revision = useUiValue(store, (s) => `${s.revision}:${s.reconnects}`);
  const timeZone = useUiValue(store, (s) => timeZoneOf(s.view));
  const projectId = useUiValue(store, (s) => s.view.projectId);
  const idle = slice === undefined || waiting;
  const read = useRead(idle ? undefined : () => slice.header.diagnostics(), `${revision}:${idle}`);
  const line = useRef<HTMLDivElement>(null);
  useAskedDiagnostics(store, line, setChosen);
  const launchAsked = useUiValue(store, (s) => s.launchSettingsAsked);
  useEffect(() => {
    if (idle || !launchAsked) return;
    store.openedLaunchSettings();
    const proceed = () => {
      setTarget({ kind: "launch" });
      setChosen("diagnostics");
      setPresses(n => n + 1);
    };
    if (beforeLeave.current) beforeLeave.current(proceed);
    else proceed();
  }, [launchAsked, idle, store]);
  const asked = useUiValue(store, (s) => s.runCreationAsked);
  const answered = useRef(asked);
  const [creation, request] = useState(0);
  useEffect(() => {
    if (idle || !pipeline || answered.current === asked) return;
    answered.current = asked;
    const proceed = () => {
      setChosen("board");
      setPresses(n => n + 1);
      request(n => n + 1);
    };
    if (beforeLeave.current) beforeLeave.current(proceed);
    else proceed();
  }, [asked, idle, pipeline]);
  if (slice === undefined || idle) return { slots, status: {}, presses };
  const view = <DiagnosticsSection read={read} header={slice.header} safety={slice.safety} roster={slice.roster} node={slice.node} projects={data?.projects} timeZone={timeZone} />;
  const ready: Partial<Record<PaneId, PaneStatus>> = { board: { kind: "ready" } };
  const section = chosen ?? "board";
  const open = (next: Section) => {
    const proceed = () => {
      setChosen(next);
      if (next === "agents") setVisited(true);
    };
    if (section === "pipelines" && next !== section && beforeLeave.current) beforeLeave.current(proceed);
    else proceed();
  };
  const navigate = (next: ExecutorTarget) => {
    setTarget(next);
    open(next.kind === "launch" ? "diagnostics" : "agents");
  };
  const press = () => setPresses((n) => n + 1);
  const heading = section !== "board" && section !== "single" && data?.refresh ? <RefreshControl refresh={data.refresh} /> : slots.heading;
  return { slots: withSections({ ...slots, heading }, { creation, beforeLeave, pipeline, target, navigate, launch, group, actions: data?.actions, boardPort: data?.board, owner, slice, store, projects: data?.projects, projectId, task: data?.steps?.task, line, section, visited, view, diagnostics: read.data, open, press }), status: ready, presses, section };
}
