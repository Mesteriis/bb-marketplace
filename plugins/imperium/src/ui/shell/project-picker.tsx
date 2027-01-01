import { useRef, useState, useLayoutEffect, type ReactNode } from "react";
import { CreateButton } from "../board/create-button.tsx";
import { boardT } from "../board/card.tsx";
import type { BoardActionsPort, ProjectsPort, ProjectsSnapshot } from "../ports.ts";
import { IntroduceDialog } from "../projects/introduce-dialog.tsx";
import { BindingDialog, projectLabels } from "../projects/binding-dialog.tsx";
import { statusNotice, useProjects } from "../projects/projects-pane.tsx";
import { projectsT, serverName, type ProjectsTranslator } from "../projects/server-badge.tsx";
import { useUiValue, type UiStore } from "../state/view-state.ts";
import { groupWords } from "../i18n/ru/pipeline.ts";
import type { WorkspaceGroupPicker } from "../pipeline/workspace-groups.ts";
import { shellT } from "./i18n.ts";

const ALL = "all";
const BIND = "bind";
const GROUP = "group:";
const REFRESH_GROUPS = "refresh-groups";
/** A project's value is marked, so no id can be read as an item of the list. */
const OF = "project:";

const STYLE = `
[data-part="header"]:has(>[data-part="project-picker"]){flex-wrap:wrap;row-gap:4px}
[data-part="header"]>[data-part="project-picker"]{padding-inline:6px 12px;border-right:1px solid var(--border)}
[data-part="project-picker"]{display:flex;align-items:center;gap:6px;color:var(--foreground)}
[data-part="project-picker"]>b{background:var(--primary);color:var(--primary-foreground);border-radius:6px;padding:2px 6px}
[data-part="project-picker"]>select{field-sizing:content;max-width:min(18em,46cqw);font:600 13px system-ui;color:inherit;background:var(--background);border:none;text-overflow:ellipsis}
[data-part="project-picker"]>dialog:not(.imperium-introduce){margin:auto;padding:16px;width:min(460px,95vw);max-height:85vh;border:1px solid var(--border);border-radius:16px;background:var(--background);color:var(--foreground);font:14px/1.45 system-ui;white-space:normal}
[data-part="project-picker"]>dialog:not(.imperium-introduce)::backdrop{background:color-mix(in srgb,var(--background) 55%,transparent)}
[data-part="project-picker"]>dialog>button{float:right;padding:4px 9px;border-radius:6px;background:var(--accent);cursor:pointer}
[data-part="project-picker"]>dialog [data-part=projects-sidebar]{height:auto}
[data-part="project-picker"]>dialog [data-part=window]{position:static;width:auto}
[data-part="project-picker"] [data-part="window"] { position: fixed; top: 8px; right: 8px; z-index: 50; width: min(420px, calc(100vw - 16px)); }
[data-part="project-picker"] [role="dialog"]:not(.imperium-introduce) { box-sizing: border-box; display: flex; flex-direction: column; gap: 8px; max-height: calc(100vh - 16px); overflow: auto; padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--background); color: var(--foreground); }
[data-part="project-picker"] [role="dialog"]:not(.imperium-introduce) label { display: flex; flex-direction: column; gap: 2px; }
[data-part="project-picker"] [role="dialog"]:not(.imperium-introduce) :is(button, select, input) { font: inherit; color: inherit; background: transparent; border: 1px solid var(--border); border-radius: .6em; padding: 3px 8px; }
`;

/** The projects the list of the sidebar shows, and the chosen one even without an active binding. */
const choicesOf = (data: ProjectsSnapshot | undefined, selected: string | null) =>
  (data?.projects ?? []).filter((p) => p.projectId === selected || p.bindings.some((b) => b.state === "active"));

export function ProjectPicker({ store, port, children, snapshot, binding, setBinding, showDetails, closeDetails, groups, t = projectsT }: { snapshot: ReturnType<typeof useProjects>; binding: boolean; setBinding: (value:boolean)=>void; children: ReactNode; showDetails?: boolean; closeDetails?: () => void; readonly store: UiStore; readonly port: ProjectsPort; readonly groups?: WorkspaceGroupPicker; readonly t?: ProjectsTranslator }) {
  const { data, status, load } = snapshot;
  const selected = useUiValue(store, (s) => s.view.projectId);
  const [detailsOpen, setDetails] = useState(false);
  const details = detailsOpen || showDetails;
  const introducing = binding && port.introduce !== undefined;
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current;
    node?.showModal?.();
    return () => node?.close?.();
  }, [details, binding]);
  const [refused, setRefused] = useState(false);
  const select = useRef<HTMLSelectElement>(null);
  const choices = choicesOf(data, selected);
  const labels = projectLabels(choices, (nodeId) => {
    const node = data?.nodes.find((n) => n.nodeId === nodeId);
    return node === undefined ? nodeId : serverName(t, node);
  });
  const selectedGroup = selected === null ? groups?.selected : undefined;
  const groupOptions = groups?.options ?? [];
  const groupValue = selectedGroup === undefined ? undefined : GROUP + selectedGroup.id;
  const choose = (value: string) => {
    if (value === "details") return setDetails(true);
    if (value === BIND) return setBinding(true);
    if (value === REFRESH_GROUPS) {
      // Для действия возвращаем подпись текущей области сразу, ещё до ответа Workspaces.
      if (select.current) select.current.value = groupValue ?? (selected === null ? ALL : OF + selected);
      return void groups?.refresh();
    }
    const group = groupOptions.find(({ id }) => GROUP + id === value);
    const ok = store.selectProject(group !== undefined || value === ALL ? null : value.slice(OF.length));
    setRefused(!ok || groups?.select(group) === false);
  };
  const close = () => {
    dialog.current?.close?.();
    setDetails(false);
    closeDetails?.();
    setBinding(false);
    select.current?.focus();
  };
  return (
    <span data-part="project-picker">
      <style>{STYLE}</style>
      {selected && <b aria-hidden="true">{choices.find(p=>p.projectId===selected)?.name[0]?.toUpperCase()}</b>}
      <select ref={select} aria-label={shellT("shell.strip.projects")} value={groupValue ?? (selected === null ? ALL : OF + selected)} onChange={(event) => choose(event.target.value)}>
        <option value={ALL}>{t("projects.all")}</option>
        {(groupOptions.length > 0 || selectedGroup) && <optgroup label={groupWords.groups}>
          {groupOptions.map(({ id, name }) => <option key={id} value={GROUP + id}>{name}</option>)}
          {selectedGroup && !groupOptions.some(({ id }) => id === selectedGroup.id) &&
            <option value={groupValue}>{selectedGroup.name}</option>}
        </optgroup>}
        {choices.map((project, at) => <option key={project.projectId} value={OF + project.projectId}>{labels[at]}</option>)}
        {(groups?.canRefresh || selectedGroup) && <option value={REFRESH_GROUPS}>{groupWords.refresh}</option>}
        {data === undefined ? null : <option value={BIND}>{t(port.introduce === undefined ? "projects.bind" : "projects.introduce.title")}</option>}
      <option value="details">{t("projects.details")}</option>
      </select>
      {refused ? <span role="alert">{t("projects.selectFailed")}</span> : null}
      {groups?.failed && !selectedGroup && <span role="status">{groupWords.unavailable}</span>}
      {statusNotice(t, status)}
      {introducing && <IntroduceDialog t={t} port={port} opener={select} onAnswer={load} onClose={close} />}
      {(details || (binding && !introducing)) && <dialog ref={dialog} aria-label={details ? t("projects.details") : t("projects.bind")}
        onCancel={e=>{ e.preventDefault(); close(); }}>
        {details && <><button type="button" aria-label={boardT("board.quick.close")} onClick={close}>×</button>{children}</>}
      {binding && !introducing && data !== undefined ? (
        <div data-part="window">
          <BindingDialog t={t} port={port} nodes={data.nodes} projects={data.projects} onAnswer={load} onClose={close} />
        </div>
      ) : null}
      </dialog>}
    </span>
  );
}

export function FirstAction({ store, port, actions }: { store: UiStore; port: ProjectsPort; actions: BoardActionsPort }) {
  const { data, status, load } = useProjects(port, store, false);
  const [binding, setBinding] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (!data) return statusNotice(projectsT, status);
  const bound = choicesOf(data, null).length > 0;
  return (
    <div data-part="first-action">
      {bound && !binding ? <CreateButton actions={actions} store={store} label={boardT("board.first.create")} /> : (
        <span data-part="project-picker">
          <style>{STYLE}</style>
          <button type="button" ref={button} data-first="" onClick={() => setBinding(true)}>{port.introduce === undefined ? boardT("board.first.bind") : projectsT("projects.introduce.title")}</button>
          {binding && port.introduce !== undefined
            ? <IntroduceDialog port={port} opener={button} onAnswer={load} onClose={() => { setBinding(false); button.current?.focus(); }} />
            : binding ? <div data-part="window">
            <BindingDialog t={projectsT} port={port} nodes={data.nodes} projects={data.projects} onAnswer={load}
              onClose={() => { setBinding(false); button.current?.focus(); }} />
          </div> : null}
        </span>
      )}
    </div>
  );
}
