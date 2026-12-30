// P4-14: порт шапки поверх RPC панели: чтения `view.team`, `view.diagnostics`, `view.workspace` и две команды настроек.
// Допуск пуска — `view.launch_gate` (T1529), тем же чтением, что у кнопки шага.
import type { Result } from "../../core/application/result.ts";
import { NotSent } from "../not-sent.ts";
import type { CommandSender } from "../owner/command-sender.ts";
import type { S1Port } from "../ports.ts";
import { isTeamView } from "../s1/team-shape.ts";
import { ownDiagnostics } from "./diagnostics.ts";
import { launchGate } from "./launch-gate.ts";
import type { PanelRpc } from "./panel-rpc.ts";
import { read } from "./read.ts";

export function s1Port(rpc: PanelRpc, commands: CommandSender, changed: () => void): S1Port {
  const diagnostics = ownDiagnostics(rpc);
  const send = async (name: string, payload: unknown, commandId: string): Promise<Result> => {
    const sent = await commands.submit({ commandId, name, scope: {}, payload }, { current: () => undefined, reload: changed });
    if (sent.kind === "not_sent") throw new NotSent(sent.reason);
    return sent.result;
  };
  return {
    async team() {
      const team = await read<unknown>(rpc, "view.team");
      // Чужая форма — несостоявшееся чтение: шапка скажет это и предложит повторить.
      if (!isTeamView(team)) throw new Error("unknown_shape");
      return team;
    },
    setTeam: (input, commandId) => send("team.limits.set", input, commandId),
    setLaunch: (input, commandId) => send("launch.settings.set", input, commandId),
    diagnostics: diagnostics.read,
    launchGate: launchGate(rpc),
    async workspace(projectId) {
      const { spend } = await read<{ readonly spend: number | null }>(rpc, "view.workspace", { projectId });
      return { spend };
    },
  };
}
