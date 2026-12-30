import { useEffect, useRef } from "react";
import type { MessageAddress } from "../core/message-address.ts";
import type { TelegramAccountSelection } from "../core/contract.ts";
import type { Chat, Message } from "../core/demo.ts";

export type MessageAddressActions = {
  accounts: () => Promise<TelegramAccountSelection>;
  chat: (id: string) => Promise<Chat | null>;
  context: (id: string, messageId: string) => Promise<Message[]>;
  open: (target: { chatId: string; messageId: string; topicId?: number }) => void;
  fail: (message: string) => void;
  /** The address is handled, whatever came of it: it is replaced so that a reload does not repeat it. */
  done: () => void;
};

/**
 * Takes one address to the chat. `waiting` while the connection is still starting; a missing `connection`
 * after that means nobody is signed in, and the address is dropped rather than kept for after sign-in.
 */
export function useMessageAddress(address: MessageAddress | undefined, waiting: boolean,
  connection: string | undefined, actions: MessageAddressActions) {
  const latest = useRef(actions);
  latest.current = actions;
  const pending = useRef<{ address: MessageAddress; connection?: string; dropped?: true }>(undefined);
  useEffect(() => {
    if (!address) { pending.current = undefined; return; }
    if (waiting) return;
    if (pending.current?.address !== address) pending.current = { address, connection };
    const target = pending.current;
    if (target.dropped) return;
    // The account is checked before anything is asked about the chat: another account's chat with the
    // same id must not be requested, opened or read.
    if (!connection || target.connection !== connection) {
      target.dropped = true;
      latest.current.done();
      return;
    }
    let current = true;
    async function follow() {
      const { accountId, chatId, messageId } = target.address;
      const selected = await latest.current.accounts().catch(() => undefined);
      if (!current) return;
      if (selected && selected.selected !== accountId) return latest.current.fail("This message is from another Telegram account.");
      const chat = selected && await latest.current.chat(chatId).catch(() => null);
      if (!current) return;
      if (chat?.id !== chatId) return latest.current.fail("Could not open this Telegram chat.");
      // The topic comes from the message itself. A message that is not there still opens the chat,
      // and the chat says that it is no longer available.
      const rows = await latest.current.context(chatId, messageId).catch(() => []);
      if (!current) return;
      const topicId = rows.find(({ id }) => id === messageId)?.forumTopicId;
      latest.current.open({ chatId, messageId, ...(topicId === undefined ? {} : { topicId }) });
    }
    void follow().then(() => {
      if (!current) return;
      target.dropped = true;
      latest.current.done();
    });
    return () => { current = false; };
  }, [address, waiting, connection]);
}
