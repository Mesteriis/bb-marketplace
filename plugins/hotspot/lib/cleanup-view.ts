export const CLEANUP_RENDERER = "cleanup-panel";
export const RUNTIME_RELEASE_RENDERER = "cleanup-runtime";

type Panel = { getTabs(): { open: boolean }; close(): boolean };

interface PanelConfirmation {
  trusted: boolean;
  currentThread: string | null;
  targetThread: string;
  expiresAt: number | null;
  now: number;
}

export function asCleanupPanel(panel: unknown): Panel | null {
  if (
    typeof panel !== "object" || panel === null ||
    !("getTabs" in panel) || typeof panel.getTabs !== "function" ||
    !("close" in panel) || typeof panel.close !== "function"
  ) return null;
  return panel as Panel;
}

export function confirmPanelCollapse(confirmation: PanelConfirmation, panel: Panel | null): boolean {
  const { trusted, currentThread, targetThread, expiresAt, now } = confirmation;
  if (!trusted || currentThread !== targetThread || (expiresAt !== null && now >= expiresAt)) return false;
  return panel !== null && panel.getTabs().open && panel.close();
}
