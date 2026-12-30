// P4-14 (9)(в), (10): защитные команды шапки поверх RPC панели: `freeze_new` кампании и `effects.release` своего узла.
// Кампании и их заморозку отдаёт чтение проекта `view.workspace`.
import type { Result } from "../../core/application/result.ts";
import { NotSent } from "../not-sent.ts";
import type { CommandSender, PanelCommand } from "../owner/command-sender.ts";
import type { LaunchFreeze, SafetyPort } from "../ports.ts";
import { ownDiagnostics } from "./diagnostics.ts";
import type { PanelRpc } from "./panel-rpc.ts";
import { read } from "./read.ts";

interface Campaigns {
  readonly project?: { readonly name: string };
  readonly frozenScopes?: { readonly project: boolean; readonly node: string | null };
  readonly campaigns: readonly {
    readonly id: string; readonly title: string; readonly state: string; readonly frozen: boolean; readonly pipeline?: boolean; readonly ownFreeze?: boolean;
  }[];
}

/** Закрытой кампании замораживать нечего. */
const CLOSED = new Set(["completed", "cancelled"]);

function entries({ campaigns, project, frozenScopes }: Campaigns, projectId: string): LaunchFreeze[] {
  const rows = campaigns.flatMap(({ id, title, state, frozen, pipeline, ownFreeze }): LaunchFreeze[] => {
    if (ownFreeze !== true && (pipeline === true || CLOSED.has(state))) return [];
    return [{ campaignId: id, title, frozen, ...(frozen && ownFreeze === false ? { inherited: true } : {}) }];
  });
  if (frozenScopes?.project === true) rows.push({ scope: { project: projectId }, title: project?.name ?? projectId, frozen: true });
  if (frozenScopes?.node) rows.push({ scope: { node: frozenScopes.node }, title: frozenScopes.node, frozen: true });
  return rows;
}

export function safetyPort(rpc: PanelRpc, commands: CommandSender, changed: () => void): SafetyPort {
  const own = ownDiagnostics(rpc);
  const send = async (command: PanelCommand): Promise<Result> => {
    const sent = await commands.submit(command, { current: () => undefined, reload: changed });
    if (sent.kind === "not_sent") throw new NotSent(sent.reason);
    // Что бы ни ответил сервер, состояние берётся из чтения, а не из ответа.
    changed();
    return sent.result;
  };
  return {
    async campaigns(projectId) {
      return entries(await read<Campaigns>(rpc, "view.workspace", { projectId }), projectId);
    },
    freeze: (campaignId, commandId) => send({ commandId, name: "freeze_new", scope: { campaign: campaignId }, payload: {} }),
    thaw: (scope, commandId) => send({ commandId, name: "launch.unfreeze", scope, payload: {} }),
    async release({ bootId, pendingHash }, commandId) {
      // Без своего узла команду не из чего собрать: она не уходила, и это не неподтверждённый исход.
      const node = await own.node().catch(() => { throw new NotSent("no_node"); });
      return send({ commandId, name: "effects.release", scope: { node }, payload: { boot_id: bootId, pending_hash: pendingHash } });
    },
  };
}
