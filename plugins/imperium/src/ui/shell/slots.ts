import type { ReactNode } from "react";

/**
 * Mount points of the three areas. Other P4 tasks put their components here.
 *
 * Slot contract: the content of a slot is mounted once and keeps its state (typed drafts, a chat's
 * scroll and composer) through every change of the shell: collapsing the pane, and any status of the
 * data source (ready, loading, empty, unconnected, error). When the pane is collapsed or has no data
 * to show, the content stays in the tree but is hidden, inert and aria-hidden, so it is neither
 * focusable nor read out. A slot that needs to know it is hidden must not rely on unmounting.
 */
export interface ShellSlots {
  readonly projects?: ReactNode;
  readonly board?: ReactNode;
  readonly single?: ReactNode;
  /** The heading of the centre when it shows another section than the board. */
  readonly boardHeading?: string;
  readonly right?: ReactNode;
  /** Beside the heading of the centre («Обновить», D1113). */
  readonly heading?: ReactNode;
  /** Extra header controls (search, filters, create), right of the title. */
  readonly headerEnd?: ReactNode;
  /** What concerns the whole panel (the owner's notices and windows), above the areas; renders nothing when idle. */
  readonly top?: ReactNode;
}

export type PaneId = "projects" | "board" | "right";

/** Reading and Tab order of the areas. */
export const PANE_ORDER: readonly PaneId[] = ["projects", "board", "right"];

export const PANE_TESTID: Readonly<Record<PaneId, string>> = {
  projects: "projects-pane",
  board: "board-pane",
  right: "right-pane",
};

export const ROOT_TESTID = "imperium-root";
