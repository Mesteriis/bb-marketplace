// T1528: порт кнопки шага (P4-14) поверх RPC панели — на карточке доски и во вкладке «Задача». Подпись и отправка — у
// отправителя P4-01c; чтения: `view.task`, `view.diagnostics` своего узла, `view.launch_gate`, `view.assign_options`.
import type { CommandSender } from "../owner/command-sender.ts";
import type { StepPort } from "../ports.ts";
import { assignList, checkHost } from "./board-actions-port.ts";
import { nodesOf, type BoardShared } from "./board-port.ts";
import { cancelVia } from "./cancel-port.ts";
import { ownDiagnostics } from "./diagnostics.ts";
import { launchGate } from "./launch-gate.ts";
import type { PanelRpc } from "./panel-rpc.ts";
import { read } from "./read.ts";

/** The pairs with the nodes of the board, which name theirs; an unread board leaves the identifiers. */
async function pairs(rpc: PanelRpc, shared: BoardShared, taskId: string) {
  const list = await assignList(rpc, shared, taskId);
  const nodes = await shared.view(rpc).then(nodesOf, () => []);
  return Object.assign([...list], { corrupt: list.corrupt, total: list.total, nodes });
}

export function stepPort(rpc: PanelRpc, commands: CommandSender, shared: BoardShared, changed: () => void): StepPort {
  return {
    projectName: (taskId) => shared.nameOf(taskId, "project"),
    task: (taskId) => read<unknown>(rpc, "view.task", { taskId }),
    diagnostics: ownDiagnostics(rpc).read,
    launchGate: launchGate(rpc),
    assignOptions: (taskId) => pairs(rpc, shared, taskId),
    cancel: cancelVia(rpc, commands, changed),
    async submit(command, options) {
      const reload = () => {
        options.reload();
        changed();
      };
      const sent = await commands.submit(command, { ...options, reload });
      if (sent.kind === "answer" && (sent.result.status === "ok" || sent.result.status === "accepted_pending")) {
        changed();
        if (command.name === "task.assign") void checkHost(rpc, shared, command, changed);
      }
      return sent;
    },
  };
}
