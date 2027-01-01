// The project list (screens.md §2, card P4-03): «all projects» and the projects of the organisation grouped by the BB
// server they are bound on. Equal names or equal local ids of different servers never merge. The pane does not know
// where it is mounted (D36): it needs the projects port and the ui-store. The list is a treegrid: rows are walked with
// the arrows, and the buttons of the current row are one Tab away.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { PaneStatus, ProjectsPort, ProjectsSnapshot, ProjectWork } from "../ports.ts";
import { areaStatus } from "../state/use-data.ts";
import { timeZoneOf, useUiValue, type UiStore } from "../state/view-state.ts";
import { IntroduceDialog } from "./introduce-dialog.tsx";
import { BindingDialog } from "./binding-dialog.tsx";
import { useFocusKeeper } from "./focus-keeper.ts";
import { line, type Look } from "./project-row.tsx";
import { acceptsAssignments, projectsT, type ProjectsTranslator } from "./server-badge.tsx";
import { useTree, type TreeState } from "./tree-keys.ts";
import { bindingKey, itemsOf, groupByNode, hasUnbound, listed, type Row } from "./tree-model.ts";
import { useUnbind } from "./use-unbind.ts";

export { acceptsAssignments, groupByNode };
export type { NodeGroup, Row } from "./tree-model.ts";

interface Loaded {
  readonly data?: ProjectsSnapshot;
  readonly error?: { readonly details?: string };
}

/** Loads on mount, on a new revision or reconnection of the single check, and on request; a late answer is dropped. */
export function useProjects(port: ProjectsPort | undefined, store: UiStore, showUnbound: boolean) {
  const revision = useUiValue(store, (s) => s.revision);
  const reconnects = useUiValue(store, (s) => s.reconnects);
  const [loaded, setLoaded] = useState<Loaded>({});
  const asked = useRef(0);
  const load = useCallback(() => {
    if (port === undefined) return;
    const mine = ++asked.current;
    port.list().then(
      (data) => { if (mine === asked.current) setLoaded({ data }); },
      (error: unknown) => {
        if (mine === asked.current) setLoaded((old) => ({ ...old, error: { details: error instanceof Error ? error.message : String(error) } }));
      },
    );
  }, [port]);
  useEffect(load, [load, revision, reconnects]);
  const isEmpty = (d: ProjectsSnapshot) => listed(d, showUnbound).length === 0;
  const status = areaStatus<ProjectsSnapshot>({ hasSource: port !== undefined, ...loadedOf(loaded), isEmpty, onRetry: load });
  return { data: loaded.data, status, load };
}

const loadedOf = ({ data, error }: Loaded) => ({ data, error });

/** Loading, a failed first load, or the notice over data a failed refresh left behind. */
export function statusNotice(t: ProjectsTranslator, status: PaneStatus): ReactNode {
  if (status.kind === "unconnected") return <p data-part="note">{t("shell.unconnected")}</p>;
  if (status.kind === "loading") return <p data-part="note" role="status">{t("common.loading")}</p>;
  const failure = status.kind === "error" ? status : status.staleError;
  if (failure === undefined) return null;
  const first = status.kind === "error";
  return (
    <div data-part={first ? "refusal" : "stale"} role={first ? "alert" : "status"}>
      {first ? null : <p>{t("shell.conn.stale")}</p>}
      <p>{t("shell.error.load")}</p>
      {failure.details === undefined ? null : <details><summary>{t("shell.error.details")}</summary><pre>{failure.details}</pre></details>}
      <button type="button" onClick={failure.onRetry}>{t("common.retry")}</button>
    </div>
  );
}

/** The open dialog; closing returns the focus to the button that opened it. */
function useDialog(want: (key: string) => void) {
  const [open, setOpen] = useState<{ readonly opener: string; readonly rebind?: string } | null>(null);
  const close = () => {
    want(open!.opener);
    setOpen(null);
  };
  return { open, show: setOpen, close };
}

const STYLE = `
[data-testid="projects-list"] { padding: 4px 8px; font-size: 13px; overflow-wrap: anywhere; }
[data-testid="projects-list"] [role="row"] { padding: 4px 6px; border-radius: 4px; cursor: pointer; }
[data-testid="projects-list"] [role="row"][aria-level="2"] { padding-left: 18px; }
[data-testid="projects-list"] [role="row"][aria-selected="true"] { background: var(--muted); }
[data-testid="projects-list"] [role="row"][data-stale="true"] [data-part="label"] { opacity: 0.6; }
[data-testid="projects-list"] [role="gridcell"], [data-testid="projects-list"] [data-part="actions"] { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; }
[data-testid="projects-list"] [data-part="label"] { min-width: 0; }
[data-testid="projects-list"] [data-part="server"], [data-testid="projects-list"] [data-part="note"] { color: var(--muted-foreground); font-size: 12px; }
[data-testid="projects-list"] [data-part="mark"], [data-testid="projects-list"] [data-part="blocked"] { border: 1px solid var(--border); border-radius: 4px; padding: 0 4px; font-size: 12px; }
[data-testid="projects-list"] [data-part="work"] { color: var(--muted-foreground); font-size: 12px; }
[data-testid="projects-list"] [data-part="details"] { display: flex; flex-basis: 100%; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; font-size: 12px; overflow-wrap: anywhere; }
[data-part="project-passport"], [data-part="project-rules"] { flex-basis: 100%; min-width: 0; display: grid; justify-items: start; gap: 8px; padding-block: 8px; }
[data-part="project-passport"] dl, [data-part="project-rules"] dl { align-self: stretch; justify-self: stretch; display: grid; grid-template-columns: minmax(7.5em, 34%) minmax(0, 1fr); align-items: baseline; gap: 8px 12px; margin: 0; }
[data-part="project-passport"] dd, [data-part="project-rules"] dd { margin: 0; min-width: 0; }
[data-part="project-passport"] dd input, [data-part="project-rules"] dd input { width: 100%; box-sizing: border-box; }
[data-part="project-passport"] small { display: block; margin-top: 4px; color: var(--muted-foreground); }
[data-part="passport-toggle"] { display: flex; align-items: center; gap: 6px; }
@media (max-width: 600px) {
  [data-part="project-passport"] dl, [data-part="project-rules"] dl { grid-template-columns: minmax(0, 1fr); gap: 4px; }
  [data-part="project-passport"] dd + dt, [data-part="project-rules"] dd + dt { margin-top: 4px; }
}
[data-part="project-rules"] { border-top: 1px solid var(--border); }
[data-part="project-rules"] [data-part="rule-offer"],
[data-part="project-rules"] [data-part="active-rules"],
[data-part="project-rules"] [data-part="rule-editor"] { width: 100%; box-sizing: border-box; min-width: 0; }
[data-part="rule-offer"] { display: grid; gap: 8px; padding: 8px; border: 1px solid var(--border); border-radius: 4px; background: var(--background); }
[data-part="rule-offer"] p, [data-part="rule-offer"] ol { margin: 0; }
[data-part="rule-offer"] ol { padding-inline-start: 20px; }
[data-part="rule-offer"] li + li { margin-top: 6px; }
[data-part="project-rules"] code { display: block; min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
[data-part="rule-offer"] li code { color: var(--muted-foreground); }
[data-part="active-rules"] { display: grid; gap: 8px; padding: 0; margin: 0; list-style: none; }
[data-part="active-rules"] li { display: grid; gap: 4px; border-bottom: 1px solid var(--border); padding-block-end: 8px; }
[data-part="rule-actions"] { display: flex; flex-wrap: wrap; gap: 4px 8px; }
[data-part="rule-editor"] { display: grid; gap: 8px; }
[data-testid="projects-list"] [data-part="campaigns"] { display: flex; flex-basis: 100%; flex-direction: column; }
[data-testid="projects-list"] [data-part="commit"] { min-width: 0; overflow-wrap: anywhere; user-select: all; }
[data-testid="projects-list"] [data-part="stale"], [data-testid="projects-list"] [data-part="refusal"] { margin: 6px 0; padding: 6px 8px; border: 1px solid var(--border); border-radius: 4px; }
[data-testid="projects-list"] button, [data-testid="projects-list"] select, [data-testid="projects-list"] input:not([type="checkbox"]) { font: inherit; color: inherit; background: transparent; border: 1px solid var(--border); border-radius: 4px; padding: 3px 8px; max-width: 100%; }
[data-testid="projects-list"] button[aria-disabled="true"] { opacity: 0.5; cursor: default; }
[data-testid="projects-list"] [data-part="dialog"] { display: flex; flex-direction: column; gap: 8px; }
[data-testid="projects-list"] [data-part="dialog"] label { display: flex; flex-direction: column; gap: 2px; }
[data-testid="projects-list"] [data-part="toggle-unbound"] { display: flex; align-items: center; gap: 6px; margin: 6px 0; }
[data-testid="projects-list"] :focus-visible { outline: 2px solid var(--ring, currentColor); outline-offset: -2px; }
`;

export interface ProjectsPaneProps {
  readonly detailsBinding?: string | undefined;
  readonly sidebar?: boolean;
  readonly campaign?: Look["campaign"];
  readonly store: UiStore;
  /** Absent: nothing is wired, so nothing is claimed about the projects. */
  readonly port?: ProjectsPort | undefined;
  /** Counters of the board read (P4-04b (5)); absent: nothing is claimed about the work of a project. */
  readonly work?: readonly ProjectWork[] | undefined;
  readonly now?: (() => number) | undefined;
  readonly t?: ProjectsTranslator;
}

/** What stands for the data, the treegrid itself and the switch for unbound rows. */
function ListView({ look, tree, status, unbound }: {
  readonly look: Look;
  readonly tree: TreeState;
  readonly status: PaneStatus;
  /** Absent: the snapshot has no unbound rows. */
  readonly unbound: { readonly shown: boolean; readonly toggle: () => void } | undefined;
}) {
  const { t } = look;
  return (
    <>
      {tree.refused ? <p data-part="refusal" role="alert">{t("projects.selectFailed")}</p> : null}
      {statusNotice(t, status)}
      {status.kind === "empty" ? <p data-part="note">{t("projects.empty")}</p> : null}
      {status.kind === "ready" ? <div role="treegrid" aria-label={t("projects.list")}>{tree.items.map((item) => line(look, tree, item))}</div> : null}
      {unbound === undefined ? null : (
        <label data-part="toggle-unbound">
          <input type="checkbox" checked={unbound.shown} onChange={unbound.toggle} />
          {t("projects.showUnbound")}
        </label>
      )}
    </>
  );
}

const byProject = (work: readonly ProjectWork[] = []): ReadonlyMap<string, ProjectWork> => new Map(work.map((of) => [of.projectId, of]));

/** A set of keys and the switch of one of them. */
function useToggled(initial?: string) {
  const [on, setOn] = useState<ReadonlySet<string>>(() => new Set(initial ? [initial] : []));
  const toggle = (key: string) => setOn((old) => {
    const next = new Set(old);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  return [on, toggle] as const;
}

export function ProjectsPane({ campaign, sidebar, store, port, work, detailsBinding, now = Date.now, t = projectsT }: ProjectsPaneProps) {
  const [showUnbound, setShowUnbound] = useState(false);
  const { data, status, load } = useProjects(port, store, showUnbound);
  const groups = data === undefined ? [] : groupByNode(data, showUnbound);
  const grouped = useTree(groups, store, detailsBinding ? bindingKey(detailsBinding) : undefined);
  const flat = !!sidebar && data?.nodes.length === 1 && groups.length === 1 && groups[0]!.node.local && groups[0]!.node.linkState === "up";
  const items = flat ? itemsOf(groups, new Set()).filter((item) => !("group" in item)) : grouped.items;
  const tree = flat ? { ...grouped, items, tabbed: items.some(item => item.key === grouped.tabbed) ? grouped.tabbed : "all" } : grouped;
  const keeper = useFocusKeeper();
  const unbind = useUnbind(port, load, keeper.want, t);
  const dialog = useDialog(keeper.want);
  const selected = useUiValue(store, (s) => s.view.projectId);
  const timeZone = useUiValue(store, (s) => timeZoneOf(s.view));
  const rebind = ({ project, binding }: Row) => dialog.show({ opener: `rebind:${binding.bindingId}`, rebind: project.projectId });
  const [detailed, toggleDetails] = useToggled(detailsBinding);
  const look: Look = { flat, campaign, t, now: now(), timeZone, selected, unbind, rebind, work: byProject(work), store, port, detailed, toggleDetails };
  const unbound = data !== undefined && hasUnbound(data) ? { shown: showUnbound, toggle: () => setShowUnbound(!showUnbound) } : undefined;
  // The dialog takes the list's place: no layer over the shell (ADR-0004 §3.2а).
  const shown = port !== undefined && data !== undefined ? { port, data } : undefined;
  const open = shown !== undefined && dialog.open !== null;
  return (
    <div data-testid="projects-list" ref={keeper.root} onFocus={keeper.onFocus} onBlur={keeper.onBlur}>
      <style>{STYLE}</style>
      {open ? (
        dialog.open!.rebind === undefined && shown.port.introduce !== undefined
          ? <IntroduceDialog t={t} port={shown.port} onAnswer={load} onClose={dialog.close} />
          : <BindingDialog t={t} port={shown.port} nodes={shown.data.nodes} projects={shown.data.projects} rebind={dialog.open!.rebind} onAnswer={load} onClose={dialog.close} />
      ) : <ListView look={look} tree={tree} status={status} unbound={unbound} />}
      {open || shown === undefined ? null : (
        <button type="button" data-focus="bind" onClick={() => dialog.show({ opener: "bind" })}>{t(shown.port.introduce === undefined ? "projects.bind" : "projects.introduce.title")}</button>
      )}
    </div>
  );
}
