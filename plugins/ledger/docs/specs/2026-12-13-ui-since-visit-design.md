# Ledger UI: «С прошлого визита» — what moved while the owner was away

Source: the owner's word of 12.12.2026 — eight interface improvements taken «по своему усмотрению, без согласований»;
this is the third. The background now brings new operations and rates by itself and the open screen follows it, but
nothing says *what* moved: the owner opens «Обзор» in the morning and compares the figures with yesterday's from memory.

## The rule

The card only reports. It compares what «Обзор» showed at the end of the last visit with what it shows now — the same
answers of the server, read by the same screen. Nothing is recalculated for it, no period is touched, and opening the
screen writes nothing to the plugin's base.

## Approaches

- Remember the figures in the browser — nothing on the server, but each device has its own «прошлый визит», and the
  owner's sums lie in the browser's storage.
- Rebuild «then» from the journals on the server — exact, but the forecast and the envelopes of a past moment cannot
  be rebuilt without counting again, which the rule forbids.
- **Keep what the screen saw, on the server** — taken: a small record in the host's key-value rows (`bb.storage.kv`,
  not the plugin's base), one an actor, the same on every device.

## What is kept and compared

- **Figures** as «Обзор» read them: «Свободно» and «На счетах» of each region (the cashflow's envelopes), the forecast's
  end of the quarter of each region (the forecast's third row). The forecast rolls with the month: its row's month is
  kept with the sum and only the same month is compared, so a new month is not read as a change. A sum is compared with the same sum in the same
  currency; the regions are never added.
- **Counts** of «Требует внимания», one a source.
- **Operations** — how many the accounts hold; the server counts them itself (the wallets' counts left out).
- A source the screen did not read is absent from the record and is not compared: an unread source is not a change.

## When a visit begins

`visits.open` is called once when «Обзор» has read its figures. Openings within 30 minutes are one visit: the record
the visit is compared with stays, so the card does not change while the owner walks through the sections. An opening
after more than 30 minutes begins a new visit, compared with what the last one saw at its end. «Скрыть»
(`visits.dismiss`) tells nothing more in this visit; the next one is compared with what this one saw.

## The screen

A card above the figures of «Обзор», only when something moved: «С прошлого визита», «Прошлый визит — вчера в 18:20»
and a row a change — the figure's name, the signed difference, «было … стало …»; «Новых операций: 12»; a count of «Требует
внимания» with its difference. A row opens the section the figure lives in. «Скрыть» folds the card away. No change —
no card.

## The server

`visits.open` (the screen's figures in, the changes out) and `visits.dismiss`, both with the archive right. The core
(`core/visits`) decides when a visit begins and what moved; the adapter keeps the record.

## Not done

- The record lies in the host's key-value rows: it is not part of the plugin's backups and stays when the plugin is
  removed (one record: the figures and counts of the last visit).
- «Обзор» left open all day asks once, when it opened: what moved while it stood open is told on the next visit.
- Two tabs hiding and opening at once may tell a change twice; nothing is lost or invented.

- No history of visits: one record, the last.
- No notification outside the screen.
- The contracts' month overview is not compared: the card is of the owner's money as a whole.

## Checks

- `tests/visits/model.test.ts` — the first opening, the same visit, a new visit, a hidden one, what moved and in which
  order, sources read on one side only, different currencies, exact subtraction.
- `tests/visits/rpc.test.ts` — the server over a moving clock: nothing on the first opening, the same visit, the next
  morning with new operations, the same answer on a second opening, «Скрыть», the next visit; no write to the plugin's
  base; malformed input and a damaged record.
- `tests/ui-visit/model.test.ts`, `moments.test.ts` — the rows' words; a moment in the owner's words.
- `tests/ui-visit/verify.mjs` — the stand with the server's and the browser's clocks moved together: no card on the
  first opening and within the visit, the card the next morning (compared with the visit's end, not its start), the
  same card through the visit, the rows' ways, «Скрыть», the next visits; 390, 1440 and 2560 px.
