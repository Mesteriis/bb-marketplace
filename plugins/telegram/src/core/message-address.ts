import { z } from "zod";

/** A message opened from the page address: the plugin's local account id, a chat and a message. */
export type MessageAddress = { accountId: string; chatId: string; messageId: string };

const address = /^([^/]+)\/(-?[1-9]\d{0,15})\/([1-9]\d{0,15})$/;
const uuid = z.uuid();

/** `subPath` as the route gives it, still percent-encoded: anything but the exact shape is the page root. */
export function parseMessageAddress(subPath: string): MessageAddress | undefined {
  const [, accountId, chatId, messageId] = address.exec(subPath) ?? [];
  if (!accountId || !chatId || !messageId || accountId !== "primary" && !uuid.safeParse(accountId).success) return;
  return { accountId, chatId, messageId };
}
