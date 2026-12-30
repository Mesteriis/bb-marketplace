import type { ModelChoice, AgentView } from "../../core/application/view/roster-read.ts";
import { projectsT, serverName } from "../projects/server-badge.tsx";
import type { ServerNode } from "../ports.ts";
import { selectionDiff } from "./role-diff.tsx";
import { nameOf, phrase, type RosterTranslator } from "./text.ts";

const paths: Record<string, string> = {
  mechanicus: "M7 7l-5 5 5 5m10-10 5 5-5 5M14 3l-4 18",
  administratum: "M5 2h10l4 4v16H5zM9 10h6M9 15h6",
  inquisition: "M22 12a10 10 0 1 1-10-10M8 11l4 4 9-10",
};

export function Emblem({ department }: { department: string }) {
  return <span data-part="emblem" data-dept={department} aria-hidden="true">
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
      <path d={paths[department] ?? "M2 3l20 9-20 9 4-9zM6 12h16"} />
    </svg>
  </span>;
}

const modelName = ({ providerId, modelId }: ModelChoice) => providerId + " / " + modelId;

const toolKeys: Readonly<Record<string, string>> = {
  "result.report": "roster.tool.report", "task.transition": "roster.tool.handoff", "review.verify": "roster.right.review.verify",
};

function showNode(t: RosterTranslator, nodes: readonly ServerNode[] | undefined, id: string): string {
  const found = nodes?.find(({ nodeId }) => nodeId === id);
  return found === undefined ? t("roster.profile.unknownNode", { id }) : serverName(projectsT, found);
}

function DraftComparison({ comparison, t, nodes }: {
  readonly comparison: NonNullable<AgentView["comparison"]>; readonly t: RosterTranslator;
  readonly nodes: readonly ServerNode[] | undefined;
}) {
  const { published, draft } = comparison;
  const labelled = (left: readonly string[], right: readonly string[], name: (id: string) => string) =>
    selectionDiff(left, right).map((line) => line.slice(0, 2) + name(line.slice(2)));
  const groups = [
    { label: "roster.agent.model", lines: selectionDiff([modelName(published.model)], [modelName(draft.model)]) },
    { label: "roster.profile.nodes", lines: labelled(published.nodes, draft.nodes, (id) => showNode(t, nodes, id)) },
    { label: "roster.profile.permissions", lines: labelled(published.permissions, draft.permissions, (id) => nameOf(t, "right", id)) },
    { label: "roster.profile.tools", lines: labelled(published.tools, draft.tools, (id) => phrase(t, toolKeys[id] ?? "") ?? id) },
  ] as const;
  const changes = groups.filter((group) => group.lines.length > 0);
  if (changes.length === 0) return null;
  return <details data-part="profile-diff">
    <summary>{t("roster.profile.compare")}</summary>
    {changes.map(({ label, lines }) => <div key={label}>
      <strong>{t(label)}</strong><ul>{lines.map((line, index) => <li key={index}>{line}</li>)}</ul>
    </div>)}
  </details>;
}

export function Profile({ agent, t, work, nodes }: { agent: AgentView; t: RosterTranslator; work: number; nodes?: readonly ServerNode[] | undefined }) {
  const published = agent.revisions.find((rev) => rev.id === agent.publishedRevId);
  const draft = agent.revisions[0];
  return <>
    <div data-part="profile">
      <Emblem department={agent.department} />
      <div><h4>{agent.name}</h4><small>{nameOf(t, "department", agent.department)}</small></div>
      {work > 0 && <small>{t("roster.busy", { count: work })}</small>}
      {published && <small data-part="version">{t("roster.version", { revNo: published.revNo })}</small>}
    </div>
    {agent.comparison && <DraftComparison comparison={agent.comparison} t={t} nodes={nodes} />}
    {!agent.archived && <h5>{draft?.state === "draft" ? t("roster.draftTitle", { revNo: draft.revNo }) : t("roster.draftNew")}</h5>}
  </>;
}
