import { useEffect, useRef, useState } from "react";
import { useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { messageNotificationChannel, messageNotificationDelivery } from "../../core/contract.ts";
import { createAlertPresenter } from "../../core/message-alerts.ts";
import { useTelegramLocale } from "../../ui/i18n/index.tsx";
import type { rpcContract } from "../../../server.ts";
import { createNotificationDelivery } from "./desktop-message-notices.ts";
import { messageTarget } from "./message-target.ts";

/** Lives in every BB document, so notifications arrive with any page open. Renders nothing. */
export function TelegramMessageAlerts() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const { t: tr } = useTelegramLocale();
  const latest = useRef({ rpc, navigate, tr });
  latest.current = { rpc, navigate, tr };
  const [alerts] = useState(() => createAlertPresenter({
    delivery: createNotificationDelivery(),
    now: () => Date.now(),
    fallback: () => latest.current.tr("New message"),
    claim: async (connectionId, { key, chatId, topicId }) => await latest.current.rpc.call("sessionRpc", {
      connectionId, method: "claimMessageNotification",
      payload: { key, chatId, ...(topicId === undefined ? {} : { topicId }) },
    }) === true,
    open: (connectionId, notice) => {
      messageTarget.set({ connectionId, notice });
      latest.current.navigate.toPluginPanel("telegram");
    },
  }));
  useEffect(() => () => alerts.close(), [alerts]);
  useRealtime(messageNotificationChannel, (payload) => {
    const delivery = messageNotificationDelivery.safeParse(payload);
    if (delivery.success) void alerts.receive(delivery.data.connectionId, delivery.data.event);
  });
  return null;
}
