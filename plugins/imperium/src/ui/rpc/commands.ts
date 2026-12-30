// P4-01c: отправитель команд панели поверх RPC — им пользуются порты действий (P4-03b, P4-05b, P4-06b, P4-14, P4-15).
import { newCommandId } from "../command-id.ts";
import { createCommandSender, type CommandSender } from "../owner/command-sender.ts";
import type { NameOf } from "../owner/command-words.ts";
import { ownerDesk, type OwnerDesk } from "../owner/desk.ts";
import { sendCommand, type PanelRpc } from "./panel-rpc.ts";

export const panelCommands = (rpc: PanelRpc, desk: OwnerDesk = ownerDesk, nameOf?: NameOf): CommandSender =>
  createCommandSender(desk, (command, proof) => sendCommand(rpc, command, proof), newCommandId, nameOf);
