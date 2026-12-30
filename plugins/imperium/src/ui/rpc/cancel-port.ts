// T1552: «Отменить» поверх RPC панели — одно исполнение для меню карточки и для задачи с прежним тредом.
import { cancelTask } from "../board/cancel-flow.ts";
import { newCommandId } from "../command-id.ts";
import type { CommandSender } from "../owner/command-sender.ts";
import type { CancelAnswer } from "../ports.ts";
import type { PanelRpc } from "./panel-rpc.ts";
import { read } from "./read.ts";

export const cancelVia = (rpc: PanelRpc, commands: CommandSender, changed: () => void) => async (taskId: string, stopping?: () => void): Promise<CancelAnswer> => {
  const answer = await cancelTask({
    read: () => read<unknown>(rpc, "view.task", { taskId }),
    // Ревизию только что прочитали у этой же задачи: ею и сверяется отправитель.
    send: (draft) => commands.submit({ commandId: newCommandId(), ...draft }, { current: () => draft.expectedRev, reload: changed }),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    ...(stopping === undefined ? {} : { stopping }),
  });
  changed();
  return answer;
};
