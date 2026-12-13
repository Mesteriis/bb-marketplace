# Ledger UI: «Из чего складывается сумма» — a figure opens its rows

Source: the owner's word of 12.12.2026 — eight interface improvements taken «по своему усмотрению, без согласований»;
this is the fourth. The four figures of «Обзор» say a sum; to see what it is made of the owner goes to «Конверты» or
«Банковские счета» and finds the rows there.

## The rule

The rows are the server's own sums — an account's balance, an envelope, an envelope's line — and the total under them
is the figure's own envelope. The screen lists, it adds nothing up (one source of every figure in the core). A sum
without data is said so, never shown as zero.

## Approaches

- A dialog with the composition — one more layer over the screen for a glance.
- A column beside the summary — the wide dashboard has no room left for it.
- **The figure opens in place** (`details`): the pointer and the keyboard for free, the rows under the figure, the card
  grows. Taken.

## The figures

- **На счетах** — each account with its balance in its own currency («нет данных» without a statement), then «= На
  счетах» and the envelope's sum.
- **Свободно сейчас** — «На счетах», then each reserve «Свободно» subtracts (taxes, social security, subscriptions) with
  a minus; a reserve without data — «нет данных — не вычтено»; then «= Свободно».
- **Резервы и обязательства** — each reserve with its own lines under it (the quarters of the tax target, the
  subscriptions' spheres). No total row: the figure's value is the sum the summary already shows.
- **Ожидается по счетам** — the clients that owe; without invoices the figure opens nothing.
- An account in another currency than the total's (dollars in Spain) is listed apart, «не входит в итог, другая
  валюта», in a quieter style: «На счетах» counts the region's own currency.
- «Все»: the envelopes are Spain's euros plus Russia's roubles at the Bank of Russia rate; an account is shown in its own
  currency, euros and roubles count, others stay apart; the total says «в эквиваленте по курсу ЦБ РФ». Each envelope
  is converted and rounded on its own, so the rows may differ from the total by a cent. Without a rate nothing is
  counted: the rows say «нет данных», not «не вычтено».
- A minus is read as the word «минус».
- An open figure makes its card taller; the cards beside it in the row grow with it.

«Состав суммы» stays: it leads to «Конверты» for the whole picture.

## Checks

- `tests/ui-breakdown/model.test.ts` — the rows of every figure, a reserve without data, a debt, an account without a
  statement, no invoices, «Все».
- `tests/ui-breakdown/verify.mjs` — the stand: a figure opened by the pointer and by the keyboard, the rows and the
  total equal to the figure, a figure with nothing behind it, the rows' width; 1440 and 390 px.
