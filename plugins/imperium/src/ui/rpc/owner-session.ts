// P4-01c, T1558: что окно спрашивает перед подтверждением: контекст подписи и почему окно Mac не показать.
import type { SessionContextResult } from "../../core/application/assurance/owner-session.ts";
import { hearConfirm } from "../owner/confirm-mode.ts";
import type { OwnerSessionPort } from "../ports.ts";
import { ownerConfirmPort } from "./owner-confirm.ts";
import { answered, type PanelRpc } from "./panel-rpc.ts";

export async function sessionContext(rpc: PanelRpc): Promise<SessionContextResult> {
  const answer = await answered<SessionContextResult>(rpc, "owner.session.context", {});
  hearConfirm(answer);
  return answer;
}

export function ownerSessionPort(rpc: PanelRpc): OwnerSessionPort {
  return {
    context: () => sessionContext(rpc),
    presence: async () => {
      const { system } = await ownerConfirmPort(rpc).read();
      return system.available ? undefined : system.reason;
    },
  };
}
