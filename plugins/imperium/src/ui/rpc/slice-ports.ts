// T1524: порты шапки среза и раздела «Агенты» одним вызовом для `app.tsx`; сами порты — каждый своим файлом.
import type { CommandSender } from "../owner/command-sender.ts";
import type { Named } from "./board-port.ts";
import { nodePort } from "./node-port.ts";
import type { PanelRpc } from "./panel-rpc.ts";
import { rosterPort } from "./roster-port.ts";
import { s1Port } from "./s1-port.ts";
import { safetyPort } from "./safety-port.ts";

export const slicePorts = (rpc: PanelRpc, commands: CommandSender, changed: () => void, named: Named) => ({
  header: s1Port(rpc, commands, changed),
  safety: safetyPort(rpc, commands, changed),
  roster: rosterPort(rpc, commands, changed, named),
  node: nodePort(rpc, commands, changed),
});
