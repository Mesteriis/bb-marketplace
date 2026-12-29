/** Catalog gifts whose send may have happened: Telegram never answered, so sending again could charge twice. */
export type UnconfirmedGiftSends = {
  has(accountId: string, chatId: string, giftId: string): boolean;
  record(accountId: string, chatId: string, giftId: string, stars: number, at: number): void;
  clear(accountId: string, chatId: string, giftId: string): void;
  clearAccount(accountId: string): void;
};
