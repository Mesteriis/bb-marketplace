# Ledger UI: «Отмена вместо подтверждений» — a quick action offered back

Source: the owner's word of 12.12.2026 — eight interface improvements taken «по своему усмотрению, без согласований»;
this is the sixth. A quick decision either asks first (a dialog for something easy to take back) or has no way back
at all: a transfer confirmed on the account's card stays confirmed, a payee called «не подписка» disappears.

## The rule

A quick action whose way back is exact is done at once and offered back for ten seconds. A dialog stays where the step
is irreversible or deliberate: issuing an invoice or a quarterly package, cancelling an invoice, restoring a backup,
counting Russia in IRPF (a decision of 06.12.2026), a rule of «Личные финансы» changed or deleted (its relabelling has
no exact way back), forms. Nothing is applied by itself; taking back is the owner's press too.

## The bar

One for the app (`kit/undo.ts`, `kit/undo-bar.tsx`), at the bottom of Ledger's pane, a `status` region: the words of
the action and «Отменить». A newer action replaces the offer; after ten seconds it goes. «Отменить» runs the way back:
«Отменено.»; if it fails — «Не отменено: …» and «Повторить отмену».

## Where

- «Банковские счета», a proposed transfer: «Подтвердить» and «Отклонить» → back with `accounts.withdrawDecision` (the
  owner's decision deleted, the pair a plain proposal again; as in «Разбор»).
- «Подписки», «Проверьте»: «Да, подписка» → `subscriptions.confirm(false)`; «Нет» → `subscriptions.hide(false)`.
- A subscription's card: «Это не подписка» → `hide(false)`; «Отметить «Отменена»» → `cancel(null)`.

## Not done

- «Разбор» keeps its own «Отменить» of the last step (a step may be a batch).
- Other quick actions (a category hidden, the rules' order) — later, where an exact way back exists.

## Checks

- `tests/ui-undo/store.test.ts` — ten seconds, one way back, a newer offer, a failure and a retry, listeners.
- `tests/ui-undo/verify.mjs` — the account's card: confirm and take back, refuse and let the time pass, a failed way
  back tried again.
- `tests/ui-subscriptions/verify.mjs` — «Да, подписка» taken back and given again.
