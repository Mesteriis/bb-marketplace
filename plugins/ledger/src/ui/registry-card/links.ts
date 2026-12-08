// The organisation card's linked accounts on the screen (small slice 9, item 3): a link that stopped fitting is named by its
// bank and masked number when the server still knows the account.

/** A linked account no longer offered: closed, gone or not this business's (the server refuses its export). */
export const unfitLink = (index: number, label?: string) =>
  `Счёт ${index + 1} карточки${label ? ` (${label})` : ""} больше не подходит (закрыт, удалён или не этого предпринимателя): снимите отметку.`;
