/**
 * The last send of a catalog gift to a chat that the page has not seen delivered.
 * Without `sentAt` Telegram never answered; with it the gift went but no page confirmed showing that.
 */
export type GiftSendRecord = {
  chatId: string; giftId: string; stars: number; createdAt: number;
  sentAt: number | null;
  /** The page's number for this send; records written before it existed have none. */
  attemptId: string | null;
};
export type UnconfirmedGiftSends = {
  find(accountId: string, chatId: string, giftId: string): GiftSendRecord | undefined;
  findAttempt(accountId: string, attemptId: string): GiftSendRecord | undefined;
  save(accountId: string, record: GiftSendRecord): void;
  clear(accountId: string, chatId: string, giftId: string): void;
  /** Removes a delivered send the page has shown. An unknown outcome cannot be acknowledged. */
  acknowledge(accountId: string, attemptId: string): boolean;
  clearAccount(accountId: string): void;
};
