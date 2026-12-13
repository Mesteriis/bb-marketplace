# Ledger UI: «Сроки» — the next thirty days on one axis

Source: the owner's word of 12.12.2026 — eight interface improvements taken «по своему усмотрению, без согласований»;
this is the seventh. The dates live in three places: the advances of model 130 on «Налоги», the charges on
«Подписки», a contract's notices in its card, the radar's dates on its screen.

## The rule

The section lists what the sources already answer, each sum in its own currency; nothing is added up, recalculated or
sent. Reminders (a notification before a date) are a separate question for the owner, not part of this slice.

## The screen

`deadlines` («Сроки») is a section of Inbox after «Разбор». Days in order, «Срок прошёл» first:

- **Модель 130** — the carryover of the year before and an overdue quarter («не внесено», red), a quarter the server
  cannot tell paid («требует сверки» — never said as a debt) whose date has passed, a quarter due within thirty days
  (an estimate, waits for the accountant); a paid or empty quarter is not listed. From the tax target of `cashflow.view`;
  if it is not read, the other sources are listed all the same and the taxes are named as not read.
- **Подписки** — each charge of `subscriptions.forecast` («30d»), «под вопросом» said.
- **Договоры** — the last day to send a notice of `contractActions.pending` (the registry right).
- **Радар** — a law's day of effect or a filing day of `radar.summary`.

A day says its weekday and how far it is («сегодня», «завтра», «через 7 дней»). A row leads to where it is handled
(«Налоговое планирование», «Подписки», the contract's card on its review, «Фискальный радар»). A source that fails is
named with why and «Повторить»; the others stay. The screen follows the background signal.

## Not done

- Invoices' due dates: the list of invoices has none; a card per invoice would be read for each.
- IVA 303 and the Russian taxes: no dated source on the server yet.
- Reminders.
- A filing date of the radar and an advance of the same day stand as two rows: they come from two sources.
- Without the registry right the contracts' notices are not read, and the screen says so.

## Checks

- `tests/ui-deadlines/model.test.ts` — the days and their order, overdue, beyond thirty days, each kind's row, a
  quarter without a sum, today and tomorrow, nothing ahead.
- `tests/ui-deadlines/verify.mjs` — the stand: the days and sums, a row's way, a failed source with «Повторить», 390 px.
