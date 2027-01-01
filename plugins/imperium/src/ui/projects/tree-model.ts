// What the project list shows, as data: rows of the snapshot grouped by node and the lines of the treegrid.
import type { BindingRow, ProjectRow, ProjectsSnapshot, ServerNode } from "../ports.ts";

export interface Row {
  readonly project: ProjectRow;
  readonly binding: BindingRow;
}

export interface NodeGroup {
  readonly node: ServerNode;
  readonly rows: readonly Row[];
}

/** A binding to a node the list does not know is still shown, and takes no work. */
const unknownNode = (nodeId: string): ServerNode =>
  ({ nodeId, name: nodeId, local: false, admission: "pending", linkState: "unknown", confirmedAt: null });

/** Unbound rows stay in storage and are listed only on request. */
export const listed = ({ projects }: ProjectsSnapshot, showUnbound: boolean): Row[] =>
  projects.flatMap((project) => project.bindings.filter((b) => showUnbound || b.state === "active").map((binding) => ({ project, binding })));

export const hasUnbound = ({ projects }: ProjectsSnapshot): boolean => projects.some((p) => p.bindings.some((b) => b.state === "unbound"));

export function groupByNode(snapshot: ProjectsSnapshot, showUnbound: boolean): NodeGroup[] {
  const { nodes } = snapshot;
  const rows = listed(snapshot, showUnbound);
  const known = new Set(nodes.map((n) => n.nodeId));
  const strangers = [...new Set(rows.map((r) => r.binding.nodeId).filter((id) => !known.has(id)))].map(unknownNode);
  return [...nodes, ...strangers]
    .sort((a, b) => Number(b.local) - Number(a.local))
    .map((node) => ({ node, rows: rows.filter((r) => r.binding.nodeId === node.nodeId) }))
    .filter((group) => group.rows.length > 0);
}

/** One line of the treegrid: «all projects», a node or a project on it. */
export type Item =
  | { readonly key: "all" }
  | { readonly key: string; readonly group: NodeGroup; readonly open: boolean }
  | { readonly key: string; readonly row: Row; readonly node: ServerNode; readonly parent: string };

export const bindingKey = (id: string): string => `binding:${id}`;

export function itemsOf(groups: readonly NodeGroup[], closed: ReadonlySet<string>): Item[] {
  const items: Item[] = [{ key: "all" }];
  for (const group of groups) {
    const key = `node:${group.node.nodeId}`;
    const open = !closed.has(key);
    items.push({ key, group, open });
    if (open) items.push(...group.rows.map((row) => ({ key: bindingKey(row.binding.bindingId), row, node: group.node, parent: key })));
  }
  return items;
}
