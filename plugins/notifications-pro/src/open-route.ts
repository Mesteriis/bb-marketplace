export type OpenRoute =
  | { kind: "href"; href: string; clearAttention: boolean }
  | { kind: "thread"; threadId: string; clearAttention: boolean }
  | { kind: "task"; taskKey: string };

/**
 * Where a click on a center row goes. A record from another plugin never
 * clears the attention mark of a real thread.
 */
export function itemOpenRoute(item: {
  source: string;
  targetKind: string;
  targetId: string;
  href?: string;
}): OpenRoute {
  const clearAttention =
    item.targetKind === "thread" && item.source !== "external";
  if (item.href) return { kind: "href", href: item.href, clearAttention };
  if (item.targetKind === "thread") {
    return { kind: "thread", threadId: item.targetId, clearAttention };
  }
  return { kind: "task", taskKey: item.targetId };
}
