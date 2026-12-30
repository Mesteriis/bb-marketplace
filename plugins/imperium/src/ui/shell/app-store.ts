// The one ui-store of this client: every tree BB mounts (tab body, header, later host tabs) reads it.
import { createUiStore } from "../state/view-state.ts";
import { browserScrollStorage } from "./pane-storage.ts";

export const appStore = createUiStore({ scrollStorage: browserScrollStorage() });
