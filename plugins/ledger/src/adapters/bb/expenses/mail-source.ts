import { experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { mailAttachment, mailHit, mailSearchPage } from "../../../core/expenses/contracts.ts";

export function createMailSource(plugins: BbPluginApi["sdk"]["plugins"]) {
  function unavailable(): never {
    throw new experimental_PluginRpcRefusal({
      code: "conflict", message: "Поиск или вложение Mail недоступны. Проверьте подключение и разрешение на чтение.",
    });
  }

  return {
    async search(accountId: string, query: string, cursor: string | undefined, signal: AbortSignal) {
      const page = await plugins.callRpc({
        pluginId: "makosh-mail", method: "plugin_messages_search", signal, outputSchema: mailSearchPage,
        input: { accountId, query: `has:attachment ${query}`, limit: 20, ...(cursor === undefined ? {} : { cursor }) },
      }).catch(unavailable);
      if (page.messages.some(hit => hit.accountId !== accountId)) unavailable();
      return { status: "results" as const, ...page };
    },

    async attachments(accountId: string, messageId: string, signal: AbortSignal) {
      const message = await plugins.callRpc({
        pluginId: "makosh-mail", method: "plugin_message_read", signal,
        input: { messageId }, outputSchema: mailHit.pick({ id: true, accountId: true }).extend({
          attachments: z.array(mailAttachment),
        }),
      }).catch(unavailable);
      if (message.id !== messageId || message.accountId !== accountId) unavailable();
      return message.attachments.map((entry, index) => ({ index, ...entry }));
    },
  };
}
