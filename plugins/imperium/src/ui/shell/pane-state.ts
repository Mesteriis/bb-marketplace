import type { PaneState } from "../ports.ts";

export const LEFT_WIDTH = 280;
export const LEFT_COLLAPSED = 48;
export const RIGHT_WIDTH = 360;
export const RIGHT_COLLAPSED = 48;

export type PaneAction = { readonly type: "toggle-left" } | { readonly type: "toggle-right" };

export function initialPaneState(): PaneState {
  return { leftCollapsed: false, rightCollapsed: false };
}

export function paneReducer(state: PaneState, action: PaneAction): PaneState {
  return action.type === "toggle-left"
    ? { ...state, leftCollapsed: !state.leftCollapsed }
    : { ...state, rightCollapsed: !state.rightCollapsed };
}

export function leftWidth(state: PaneState): number {
  return state.leftCollapsed ? LEFT_COLLAPSED : LEFT_WIDTH;
}

export function rightWidth(state: PaneState): number {
  return state.rightCollapsed ? RIGHT_COLLAPSED : RIGHT_WIDTH;
}

/** The centre never gets narrower than this; the body scrolls sideways instead. */
export const CENTER_MIN_WIDTH = 480;
/** Below this window width the right pane starts collapsed unless the user has saved a choice. */
export const WIDE_VIEWPORT = 1400;

export function defaultPaneState(viewportWidth: number | undefined): PaneState {
  return { leftCollapsed: false, rightCollapsed: viewportWidth !== undefined && viewportWidth < WIDE_VIEWPORT };
}
