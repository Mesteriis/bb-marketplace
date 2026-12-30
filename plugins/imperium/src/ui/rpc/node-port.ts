// T1531, P4-14 (9)(а), (б): допуск своего узла поверх RPC панели. Проверка отказа — та же команда мимо отправителя
// владельца: без доказательства она не может ничего изменить, сервер обязан отказать.
import type { Result } from "../../core/application/result.ts";
import { NotSent } from "../not-sent.ts";
import type { CommandSender } from "../owner/command-sender.ts";
import type { NodePort, NodeTarget } from "../ports.ts";
import { sendCommand, type PanelRpc } from "./panel-rpc.ts";

const admitOf = ({ nodeId, fingerprint }: NodeTarget) => ({ name: "node.admit_local", scope: { node: nodeId }, payload: { fingerprint } });

export function nodePort(rpc: PanelRpc, commands: CommandSender, changed: () => void): NodePort {
  return {
    async admit(input, commandId) {
      const sent = await commands.submit({ commandId, ...admitOf(input) }, { current: () => undefined, reload: changed });
      if (sent.kind === "not_sent") throw new NotSent(sent.reason);
      changed();
      return sent.result;
    },
    async probeUnsigned(input, commandId): Promise<Result> {
      const result = await sendCommand(rpc, { command_id: commandId, ...admitOf(input) }, undefined);
      changed();
      return result;
    },
  };
}
