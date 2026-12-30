// Монтаж формы P5-09: `campaign.create` поверх RPC панели. Проект — область команды, а не поле тела; идентификатор команды
// тех же значений держит порт: форму закрывают и набирают заново, а команда остаётся той же (D1051). Нет ответа команды
// (отмена фразы, потерянный ответ) — обещание отклоняется, форма ничего не утверждает.
import type { CampaignAnswer, CampaignFormPort } from "../campaigns/campaign-form.tsx";
import { commandIds, commandIdSpent } from "../command-id.ts";
import { NotSent } from "../not-sent.ts";
import type { CommandSender } from "../owner/command-sender.ts";

export function campaignPort(commands: CommandSender, changed: () => void): CampaignFormPort {
  const ids = commandIds();
  return {
    async create(input, proposed): Promise<CampaignAnswer> {
      const { projectId, ...payload } = input;
      const sent = await commands.submit(
        { commandId: ids.of(input, proposed), name: "campaign.create", scope: { project: projectId }, payload },
        { current: () => undefined, reload: changed },
      );
      if (sent.kind === "not_sent") throw new NotSent(sent.reason);
      const { status, error, entity_refs } = sent.result;
      if (commandIdSpent(sent.result)) ids.drop(input);
      if (status === "ok") {
        changed();
        return { ok: true, campaignId: entity_refs[0]?.id ?? "" };
      }
      if (status === "unknown" || error === undefined) throw new Error("unconfirmed");
      return { ok: false, code: error.code, status, retryable: error.retryable };
    },
  };
}
