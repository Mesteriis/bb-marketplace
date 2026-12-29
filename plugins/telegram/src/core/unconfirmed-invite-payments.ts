/** A subscription payment whose outcome Telegram never told: paying again needs the owner's consent. */
export type InvitePaymentRecord = { inviteHash: string; stars: number; createdAt: number };

export type UnconfirmedInvitePayments = {
  find: (accountId: string, inviteHash: string) => InvitePaymentRecord | undefined;
  save: (accountId: string, record: InvitePaymentRecord) => void;
  clear: (accountId: string, inviteHash: string) => void;
  clearAccount: (accountId: string) => void;
};

export function memoryInvitePayments(): UnconfirmedInvitePayments {
  const accounts = new Map<string, Map<string, InvitePaymentRecord>>();
  return {
    find: (accountId, inviteHash) => accounts.get(accountId)?.get(inviteHash),
    save: (accountId, record) => { accounts.set(accountId, (accounts.get(accountId) ?? new Map()).set(record.inviteHash, record)); },
    clear: (accountId, inviteHash) => { accounts.get(accountId)?.delete(inviteHash); },
    clearAccount: (accountId) => { accounts.delete(accountId); },
  };
}
