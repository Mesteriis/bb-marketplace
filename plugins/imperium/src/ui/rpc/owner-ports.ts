// P4-01c, T1558: порты владельца, которые панели подставляет `app.tsx`.
import type { ExportPort } from "../owner/export-settings.tsx";
import { backupPort } from "./backup-port.ts";
import type { OwnerPorts } from "../ports.ts";
import { ownerConfirmPort } from "./owner-confirm.ts";
import { ownerSessionPort } from "./owner-session.ts";
import { ownerSetupPort } from "./owner-setup.ts";
import type { PanelRpc } from "./panel-rpc.ts";

export const ownerPorts = (rpc: PanelRpc, download?: ExportPort["download"]): OwnerPorts =>
  ({ setup: ownerSetupPort(rpc), session: ownerSessionPort(rpc), confirm: ownerConfirmPort(rpc), backup: backupPort(rpc, download) });
