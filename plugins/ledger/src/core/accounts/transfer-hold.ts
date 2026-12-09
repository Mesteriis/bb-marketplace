// Small slice 16.1–16.2: when a pair in two currencies of one ZenMoney transfer is an exchange the sync leaves to the
// owner. Two countries — «рубли ушли, евро пришли»; a side whose account names no country is held as well (16.2, item 4):
// one country is known only when both accounts name it.
export type HoldSide = { currency: string; country: string | undefined };

export function exchangeHold(debit: HoldSide, credit: HoldSide): string | null {
  if (debit.currency === credit.currency) return null;
  if (!debit.country || !credit.country) return "Обмен: разные валюты, страна счёта не указана — решите сами.";
  return debit.country !== credit.country ? "Обмен: разные валюты на счетах разных стран — решите сами." : null;
}
