// The treegrid's behaviour: roving focus, arrows, collapsed nodes and the selection of a project.
import { useRef, useState, type KeyboardEvent } from "react";
import type { UiStore } from "../state/view-state.ts";
import { itemsOf, type Item, type NodeGroup } from "./tree-model.ts";

const NEXT: Record<string, (at: number, last: number) => number> = {
  ArrowDown: (at, last) => Math.min(at + 1, last),
  ArrowUp: (at) => Math.max(at - 1, 0),
  Home: () => 0,
  End: (_at, last) => last,
};

interface Tree {
  readonly items: readonly Item[];
  readonly focus: (key: string) => void;
  readonly select: (item: Item) => void;
  readonly toggle: (key: string) => void;
}

/** ← closes a node or goes to it from a project; → opens it or goes into it. */
function sideways(tree: Tree, item: Item, key: string): void {
  const left = key === "ArrowLeft";
  if ("row" in item) {
    if (left) tree.focus(item.parent);
    return;
  }
  if (!("group" in item)) return;
  if (item.open === left) tree.toggle(item.key);
  else if (!left) tree.focus(tree.items[tree.items.indexOf(item) + 1]!.key);
}

function treeKey(tree: Tree, item: Item, key: string): boolean {
  const move = NEXT[key];
  if (move !== undefined) tree.focus(tree.items[move(tree.items.indexOf(item), tree.items.length - 1)]!.key);
  else if (key === "Enter" || key === " ") tree.select(item);
  else if (key === "ArrowLeft" || key === "ArrowRight") sideways(tree, item, key);
  else return false;
  return true;
}

/** Roving tabindex, collapsed nodes and the selection of a project through the store. */
export function useTree(groups: readonly NodeGroup[], store: UiStore, initial = "all") {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [current, setCurrent] = useState(initial);
  const [refused, setRefused] = useState(false);
  const elements = useRef(new Map<string, HTMLElement>());
  const items = itemsOf(groups, closed);
  const tabbed = items.some((item) => item.key === current) ? current : "all";
  const toggle = (key: string) => setClosed((old) => {
    const next = new Set(old);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const focus = (key: string) => {
    setCurrent(key);
    elements.current.get(key)?.focus();
  };
  const select = (item: Item) => {
    if ("group" in item) return toggle(item.key);
    setRefused(!store.selectProject("row" in item ? item.row.project.projectId : null));
  };
  const tree: Tree = { items, focus, select, toggle };
  return { ...tree, tabbed, refused, elements: elements.current, setCurrent };
}

export type TreeState = ReturnType<typeof useTree>;

const modified = (event: KeyboardEvent) => event.metaKey || event.ctrlKey || event.altKey;

/** Common attributes of a row. Keys and clicks of the buttons inside it are theirs. */
export function rowProps(tree: TreeState, item: Item) {
  return {
    role: "row",
    tabIndex: tree.tabbed === item.key ? 0 : -1,
    ref: (element: HTMLDivElement | null) => {
      if (element) tree.elements.set(item.key, element);
      else tree.elements.delete(item.key);
    },
    onFocus: () => tree.setCurrent(item.key),
    onClick: (event: { target: EventTarget }) => {
      if ((event.target as Element).closest("button") !== null) return;
      tree.focus(item.key);
      tree.select(item);
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.target !== event.currentTarget || modified(event)) return;
      if (treeKey(tree, item, event.key)) event.preventDefault();
    },
  };
}
