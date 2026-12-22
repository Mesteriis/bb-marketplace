import { useEffect, useRef, useState } from "react";
import { useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { messageNotificationChannel, messageNotificationDelivery, messageNotificationReleased,
  messageNotificationReleasedChannel } from "../../core/contract.ts";
import { createAlertPresenter } from "../../core/message-alerts.ts";
import { useTelegramLocale } from "../../ui/i18n/index.tsx";
import type { rpcContract } from "../../../server.ts";
import { claimDelayMs, createNotificationDelivery } from "./desktop-message-notices.ts";
import { messageTarget } from "./message-target.ts";

/** Lives in every BB document, so notifications arrive with any page open. Renders nothing. */
export function TelegramMessageAlerts() {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const { t: tr } = useTelegramLocale();
  const latest = useRef({ rpc, navigate, tr });
  latest.current = { rpc, navigate, tr };
  const [claimant] = useState(() => crypto.randomUUID());
  const [alerts] = useState(() => createAlertPresenter({
    delivery: createNotificationDelivery(),
    delayMs: claimDelayMs(),
    now: () => Date.now(),
    fallback: () => latest.current.tr("New message"),
    claim: async (connectionId, { key, chatId, topicId }) => await latest.current.rpc.call("sessionRpc", {
      connectionId, method: "claimMessageNotification",
      payload: { key, chatId, claimant, ...(topicId === undefined ? {} : { topicId }) },
    }) === true,
    release: (connectionId, { key }) => {
      void latest.current.rpc.call("sessionRpc", { connectionId, method: "releaseMessageNotification",
        payload: { key, claimant } }).catch(() => {});
    },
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
  useRealtime(messageNotificationReleasedChannel, (payload) => {
    const released = messageNotificationReleased.safeParse(payload);
    if (released.success) void alerts.released(released.data.connectionId, released.data.key);
  });
  return null;
}
