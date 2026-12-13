# Ledger UI: the phone — the eight improvements with a finger

Source: the owner's word of 12.12.2026 — eight interface improvements taken «по своему усмотрению, без согласований»;
this is the eighth and last. The owner opens BB remotely, from a phone too: confirming a transfer or looking at a
balance there should not need a magnifier or a keyboard.

## What was seen (390×844, touch)

- «Обзор»: the freshness line (35 px) and an open-able figure (34 px) were lower than a finger's 40 px.
- «Разбор»: the keys (Enter, ⌫, →, the block «Клавиши») were offered with no keyboard.
- The bar of «Отменить» was narrow and broke its words in the middle.
- An account's card named the other side of a pair by the account's inner id; a folding heading was 35 px.
- «Перейти»: its rows were 31 px; the line of keys was shown.

## What changed

With a coarse pointer every folding heading of Ledger, the freshness line, an open-able figure, the field and the
rows of «Перейти» are 40 px high; «Разбор» hides its keys and the block «Клавиши» (the buttons say what they do);
«Перейти» hides its keys' line. The bar of «Отменить» is at least 360 px and runs across a narrow screen. The other
side of a pair on an account's card is the account's title (an account outside the list keeps its id) — on every
screen size.

## Checks

- `tests/ui-phone/verify.mjs` — 390×844 with touch: «Обзор» with the freshness line and an open figure, «Разбор»,
  an account's card with the bar, «Сроки», «Перейти» — no control under 40 px, no keys, nothing sideways.
- `tests/ui-undo/verify.mjs` — the other side's title on the card.
