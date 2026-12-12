# Ledger UI: «Разбор» — the proposed transfers one at a time

Source: the owner's word of 12.12.2026 — eight interface improvements taken «по своему усмотрению, без согласований»;
this is the first. What was seen in the live plugin (reads only): seventeen proposed transfers wait in «Требует
внимания», every one of the same sum and currency, sixteen of the same day, none held by a reason. They wait because
deciding them is slow: each pair lies inside the card of its account and shows «этот счёт · дата», without the other
account's name or the bank's words.

## The rule

The owner decides every pair; Ledger confirms nothing by itself. «Разбор» only makes the deciding quick: one pair on
screen with what is needed to decide, a key for each decision, the plain pairs together after their list was shown,
and the last decision taken back.

## Approaches

- A «confirm all» button on «Банковские счета» — cheap, but it serves neither the other things that wait nor the
  keyboard, and confirms without showing.
- Confirming plain pairs by a rule — against the owner's «ничего не применяется само».
- **A page of its own in Inbox, opened by the queue's row** — taken.

## The screen

`triage` («Разбор») is a section of Inbox between «Очередь» and «Время и встречи». The row «Переводы между своими
счетами» of «Требует внимания» and of «Очередь» opens it.

- **The pair**: «Списание» and «Поступление», each with the account's name, the signed sum, the day and the bank's own
  description; «3 из 17» above. A pair the ZenMoney sync held says why.
- **Decisions**: «Это перевод» (Enter), «Не перевод» (⌫ or Delete), «Пропустить» (→ or S). A skipped pair stays in the
  queue; when only skipped ones are left the pass says so and starts over on request.
- **Together**: when two or more pairs are plain — both sides of one day and nothing holding the pair — «Показать и
  подтвердить вместе» opens a dialog with their list and one confirming button.
- **Taking back** (Z): the last step — one pair, or every pair of one confirmation. The decision itself is deleted
  (`accounts.withdrawDecision`), whichever way the pair was decided: it is a plain proposal again, and a later sync may
  confirm it as before. Every pair of the step is tried: one whose decision is gone already is passed; one whose
  request failed stays the last step, to be taken back again — «Отменено 3 из 4» and the reason.
- **Keys**: one map (`triageKeys`), shown on the buttons and by «?». Ledger shares its document with BB, so the keys
  are heard only while the focus is inside the screen — never on a control of BB around the page. A key means nothing
  while the owner types, holds a modifier or a dialog is open; Enter on a focused button is the button's own.
- **Focus**: the screen takes the focus when it opens (unless the owner is typing somewhere) and takes it back when a
  decision removed the focused button, so the next key is heard and Tab starts from «Это перевод». A button is named
  by its words; its key is `aria-keyshortcuts`.
- **States**: loading; an error with «Повторить»; an empty queue with the way back to «Очередь».
- **Layout**: the pass (plain pairs, the last decision, the keys) in a 460 px column beside the pair from a pane of
  1100 px, under it on a narrower one.

## The server

Two additions, nothing else changes:

- `accounts.transferQueue` — the proposed pairs with both operations' days and descriptions, in the order they are
  proposed. Reads only.
- `accounts.withdrawDecision` — the owner's own decision on a pair, a confirmation or a refusal, is deleted and the
  pair is proposed again. Not a decision of this kind, so nothing to withdraw (`conflict`): a link the owner made by
  hand, a pair returned to the proposals from the account's card, a confirmation the ZenMoney sync made. The decisions
  keep no journal, here as elsewhere: a withdrawn one leaves nothing behind.

## Not done

- The other things that wait (ZenMoney's questions, the radar, the contracts) are decided on their own screens, as
  before: «Разбор» is the transfers'.
- No count of the pass is kept between visits.

## Checks

- `tests/accounts/transfer-queue.test.ts` — the queue's pairs, a decided pair leaving it, a read that writes nothing,
  a refusal and a confirmation withdrawn exactly, what is not the owner's decision, the session.
- `tests/ui-triage/model.test.ts` — the pass, the skipped, taking back (whole, in part, pair by pair with one gone
  and one failed), the plain pairs, a side's words, the keys and when they mean nothing.
- `tests/ui-triage/verify.mjs` — the stand: the row opens the page, a pair's words, every key, the dialog (and a key
  pressed in it), taking back one decision and a whole confirmation (one of them withdrawn elsewhere before), keys
  pressed with the focus off the screen, the focus after a decision, the buttons' names, the empty queue; 1440 and
  390 px.
