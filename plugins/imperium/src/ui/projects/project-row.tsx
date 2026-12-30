// The lines of the treegrid: «all projects», a node header and a project row with its buttons.
import type { KeyboardEvent, ReactNode } from "react";
import { NewCampaign } from "../campaigns/new-campaign.tsx";
import type { CampaignFormPort } from "../campaigns/campaign-form.tsx";
import { BindingDetails } from "./binding-details.tsx";
import { acceptsAssignments, ServerBadge, ServerState, type ProjectsTranslator } from "./server-badge.tsx";
import { rowProps, type TreeState } from "./tree-keys.ts";
import type { Item, Row } from "./tree-model.ts";
import type { Unbind } from "./use-unbind.ts";
import type { ProjectsPort, ProjectWork } from "../ports.ts";
import type { UiStore } from "../state/view-state.ts";

export interface Look {
  readonly flat: boolean;
  readonly campaign?: CampaignFormPort | undefined;
  readonly t: ProjectsTranslator;
  readonly now: number;
  readonly timeZone: string;
  readonly selected: string | null;
  readonly unbind: Unbind;
  /** By project id; a project absent here shows no number and no badge. */
  readonly work: ReadonlyMap<string, ProjectWork>;
  readonly store: UiStore;
  readonly port: ProjectsPort | undefined;
  /** Bindings whose details are shown, by binding id. */
  readonly detailed: ReadonlySet<string>;
  readonly toggleDetails: (bindingId: string) => void;
  /** Opens the dialog for a lost BB project. */
  readonly rebind: (row: Row) => void;
}

/** The buttons of an active binding: rebind a lost one, unbind after a confirmation. */
function RowActions({ look, row, tabIndex }: { readonly look: Look; readonly row: Row; readonly tabIndex: number }) {
  const { t, unbind } = look;
  const { bindingId, refState } = row.binding;
  const button = (focus: string, label: string, onClick: () => void, busy = false) => (
    <button type="button" tabIndex={tabIndex} data-focus={focus} aria-disabled={busy || undefined} onClick={onClick}>{label}</button>
  );
  // Older ports without a details view still need a way to unbind.
  const expanded = look.detailed.has(bindingId) || (!look.port?.baseCommits && !look.campaign);
  const phase = unbind.phases.get(bindingId);
  if (!expanded && refState !== "unavailable") return null;
  if (!expanded || phase === undefined) {
    return (
      <span data-part="actions">
        {refState === "unavailable" ? button(`rebind:${bindingId}`, t("projects.rebind"), () => look.rebind(row)) : null}
        {expanded && unbind.available ? button(`unbind:${bindingId}`, t("projects.unbind"), () => unbind.ask(bindingId)) : null}
      </span>
    );
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    unbind.keep(bindingId);
  };
  return (
    <span data-part="actions" onKeyDown={onKeyDown}>
      <span>{t("projects.unbind.question", { name: row.project.name })}</span>
      {button(`confirm:${bindingId}`, t("projects.unbind.confirm"), () => unbind.confirm(row.binding), phase === "sending")}
      {button(`keep:${bindingId}`, t("projects.unbind.keep"), () => unbind.keep(bindingId), phase === "sending")}
    </span>
  );
}

/** The number of tasks in work and the badge of blocked ones; the values come as input, nothing is counted here. */
function WorkMarks({ t, work }: { readonly t: ProjectsTranslator; readonly work: ProjectWork | undefined }) {
  if (work === undefined) return null;
  return (
    <>
      {work.inWork > 0 ? <span data-part="work">{t("projects.work", { count: work.inWork })}</span> : null}
      {work.blocked ? <span data-part="blocked">{t("projects.blocked")}</span> : null}
    </>
  );
}

/** The button that opens the details of a binding and the details themselves; nothing without their read. */
function Details({ look, row, local, tabIndex }: { readonly look: Look; readonly row: Row; readonly local: boolean; readonly tabIndex: number }) {
  const { bindingId } = row.binding;
  if (!look.port || (!look.port.baseCommits && !look.campaign)) return null;
  const shown = look.detailed.has(bindingId);
  return (
    <>
      <button type="button" tabIndex={tabIndex} data-focus={`details:${bindingId}`} aria-expanded={shown} onClick={() => look.toggleDetails(bindingId)}>
        {look.t("projects.details")}
      </button>
      {shown && look.campaign && row.binding.state === "active" ? (
        <div onClick={event => event.stopPropagation()}>
          <NewCampaign projectId={row.project.projectId} store={look.store} projects={look.port} port={look.campaign} />
        </div>
      ) : null}
      {shown && look.port.baseCommits ? <BindingDetails t={look.t} port={look.port} store={look.store} projectId={row.project.projectId} binding={row.binding} local={local} tabIndex={tabIndex} /> : null}
    </>
  );
}

function projectLine(look: Look, tree: TreeState, item: Extract<Item, { row: Row }>): ReactNode {
  const { t, unbind } = look;
  const { row, node } = item;
  const { binding, project } = row;
  const marks = [
    acceptsAssignments(node) ? null : t("projects.noAssign"),
    binding.refState === "unavailable" ? t("projects.unavailable") : null,
    binding.state === "unbound" ? t("projects.unbound") : null,
  ].filter((mark) => mark !== null);
  return (
    <div key={item.key} {...rowProps(tree, item)} aria-level={look.flat ? 1 : 2} aria-selected={look.selected === project.projectId} data-stale={node.linkState === "down"}>
      <div role="gridcell">
        <span data-part="label">{project.name}</span>
        {look.flat ? null : <ServerBadge t={t} node={node} />}
        <WorkMarks t={t} work={look.work.get(project.projectId)} />
        {marks.map((mark) => <span key={mark} data-part="mark">{mark}</span>)}
        <Details look={look} row={row} local={node.local} tabIndex={tree.tabbed === item.key ? 0 : -1} />
        {binding.state === "unbound" ? null : <RowActions look={look} row={row} tabIndex={tree.tabbed === item.key ? 0 : -1} />}
        {unbind.errors.has(binding.bindingId) ? <span role="alert" data-part="refusal">{unbind.errors.get(binding.bindingId)}</span> : null}
      </div>
    </div>
  );
}

export function line(look: Look, tree: TreeState, item: Item): ReactNode {
  if ("row" in item) return projectLine(look, tree, item);
  if (!("group" in item)) {
    return (
      <div key={item.key} {...rowProps(tree, item)} aria-level={1} aria-selected={look.selected === null}>
        <div role="gridcell"><span data-part="label">{look.t("projects.all")}</span></div>
      </div>
    );
  }
  return (
    <div key={item.key} {...rowProps(tree, item)} aria-level={1} aria-expanded={item.open}>
      <div role="gridcell"><ServerState t={look.t} node={item.group.node} now={look.now} timeZone={look.timeZone} /></div>
    </div>
  );
}
