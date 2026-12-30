// P4-05b: порт действий доски поверх RPC панели. Подпись и отправка — у отправителя P4-01c; сервер решает, годится ли пара и
// разрешён ли переход. Чтения прав субъекта вкладки нет (выход (4)): разрешено то, что входит в срез S1.
import type { CommandScope } from "../../core/application/envelope.ts";
import type { AssignOptions, CreateTargets } from "../../core/application/view/board-lists-read.ts";
import { NotSent } from "../not-sent.ts";
import type { CommandSender } from "../owner/command-sender.ts";
import type { AssignList, BoardActionsPort, BoardCommand } from "../ports.ts";
import type { BoardShared } from "./board-port.ts";
import { cancelVia } from "./cancel-port.ts";
import { campaignPort } from "./campaign-port.ts";
import type { PanelRpc } from "./panel-rpc.ts";
import type { QuickMemory } from "../s1/quick-start.ts";
import { projectsPort } from "./projects-port.ts";
import { read } from "./read.ts";
import { rosterPort } from "./roster-port.ts";
import { s1Port } from "./s1-port.ts";
import { stepPort } from "./step-port.ts";

/** Перетаскивание и меню перемещения в S1 закрыты (пакет 21, `plans/s1-live.md`); правка и ежедневные действия — T1552. */
const S1_ALLOWED = { create: true, update: true, transition: false, assign: true, manage: true } as const;

/** Что нужно сверке host: цель и тело назначения. */
type Assigned = { readonly scope: CommandScope; readonly payload: unknown };

const checkingHost = new WeakMap<BoardShared, Map<string, symbol>>();

/** Пары назначения с числом порченых профилей и общим числом. */
export async function assignList(rpc: PanelRpc, shared: BoardShared, taskId: string): Promise<AssignList> {
  const { options, corrupt, total } = await read<AssignOptions>(rpc, "view.assign_options", { taskId });
  for (const option of options) shared.named(option.profileRevisionId, option.profileName);
  return Object.assign([...options], { corrupt, total: total.total });
}

/**
 * Назначение не принято без host, под которым оно ушло (ревью T1408): запуск такой задачи закрыт. Ответ формы сверку не
 * ждёт; сменилась отметка — `changed` перечитывает ещё раз.
 */
export async function checkHost(rpc: PanelRpc, shared: BoardShared, { scope, payload }: Assigned, changed: () => void): Promise<void> {
  if (!("task" in scope) || scope.task === undefined) return;
  const taskId = scope.task;
  const pending = checkingHost.get(shared) ?? new Map<string, symbol>();
  checkingHost.set(shared, pending);
  const mine = Symbol();
  pending.set(taskId, mine);
  try {
    const { assignment } = await read<{ assignment: { hostId: string | null } | null }>(rpc, "view.task", { taskId });
    if (pending.get(taskId) !== mine) return;
    const lost = assignment?.hostId !== (payload as { readonly assignee_host_id?: unknown }).assignee_host_id;
    if (shared.hostLost(taskId) === lost) return;
    shared.setHostLost(taskId, lost);
    changed();
  } catch {
    // Без ответа отметка остаётся прежней.
  } finally {
    if (pending.get(taskId) === mine) pending.delete(taskId);
  }
}

const succeeded = (status: string): boolean => status === "ok" || status === "accepted_pending";

export function boardActionsPort(rpc: PanelRpc, commands: CommandSender, shared: BoardShared, changed: () => void, memory?: QuickMemory): BoardActionsPort {
  const actions: BoardActionsPort = {
    async submit(command) {
      const { commandId, name, scope, payload, expectedRev } = command;
      const sent = await commands.submit({ commandId, name, scope, payload, expectedRev }, {
        // Ревизия из последнего снимка, а не из команды: обновление до отправки сбрасывает подпись (D805).
        current: () => ("task" in scope ? shared.revOf(scope.task) : undefined),
        reload: changed,
      });
      if (sent.kind === "not_sent") throw new NotSent(sent.reason);
      if (!succeeded(sent.result.status)) return sent.result;
      changed();
      if (name === "task.assign") void checkHost(rpc, shared, command, changed);
      return sent.result;
    },
    allowed: async () => S1_ALLOWED,
    createTargets: async () => (await read<CreateTargets>(rpc, "view.create_targets")).targets,
    assignOptions: (taskId) => assignList(rpc, shared, taskId),
    cancel: cancelVia(rpc, commands, changed),
  };
  // T1550: «Новая задача» — те же порты и тот же отправитель, что у их экранов.
  const quick = {
    allowedProviders: async () => (await s1Port(rpc, commands, changed).team()).launch.attestedProviders,
    projects: projectsPort(rpc, commands, shared, changed), roster: rosterPort(rpc, commands, changed, shared.named),
    campaign: campaignPort(commands, changed), board: actions, steps: stepPort(rpc, commands, shared, changed),
    ...(memory === undefined ? {} : { memory }),
  };
  return { ...actions, quick };
}
