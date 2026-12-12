# Ledger UI: «Свежесть данных» — one line and «Обновить всё»

Source: the owner's word of 12.12.2026 — eight interface improvements taken «по своему усмотрению, без согласований»;
this is the second. Today the marks of old data are scattered: «устарел» beside a balance on «Конверты», the last
sync's time on «ZenMoney», «загружено сегодня» of each rate in «Настройки». To learn whether the figures of «Обзор»
can be trusted the owner opens three screens, and to bring them up to date presses three buttons.

## The rule

The line only reports and runs what the owner already has. Every state is the server's own word — `stale` of a
balance, `loadedToday` and the error of a rate, the sync's time and error — nothing is judged again on the screen but
the sync's age. Nothing is recalculated, no period is touched, nothing is applied by itself.

## Approaches

- A page «Свежесть» in «Настройки» — one more place to open; the question is asked where the figures are read.
- A mark in the top bar of every screen — three more reads on every screen for a question asked on one.
- **A line in the bar of «Обзор», beside the region switch** — taken: it stands where the figures are, costs three
  light reads on one screen and unfolds in place.

## The screen

`FreshnessLine` stands at the end of the summary's bar; under the region switch on a narrow pane.

- **The line**: «Данные свежие · синхронизация сегодня в 14:00» (without ZenMoney: «· курсы загружены сегодня»);
  «Стоит обновить: остатки 2 счетов, курсы ЕЦБ» when something is stale; «Требует внимания: ZenMoney» when a source
  failed. A dot carries the tone; the words say the same.
- **Unfolded** (a `details`): each source with its state.
  - ZenMoney — the last sync's day and time in the owner's local time; stale after three hours (the schedule is
    hourly); a failed sync and a lost connection are problems. Not listed when ZenMoney is not connected.
  - Остатки счетов — the accounts whose balance is older than seven days, with the balance's day; three are named.
  - Курсы ЕЦБ, Курсы ЦБ РФ — loaded today or not; a failed load with the source's own error.
- **The way to mend**: «Обновить всё» for what a run mends; «Загрузить выписку» opens «Банковские счета» when a stale
  account is not kept by the sync; «Открыть ZenMoney» when the connection is lost.
- **«Обновить всё»** runs together `zenmoney.sync` (connected, not running), `spainTax.refreshEcbRates` and
  `russiaTax.refreshCbrHistory`. One's refusal does not stop the others. The result is said in a `status`
  («Обновлено: ZenMoney, курсы ЕЦБ, курсы ЦБ РФ.»), what failed in an alert with the reason. After the run the line's
  sources are read again and the plugin's signal (`client/live.ts`) makes the open reading screens read again.
- **States**: «Проверка свежести данных…»; a read that failed with «Повторить».
- The line follows the background signal: after an hourly sync it says the new time by itself.

## The server

Nothing changes: `zenmoney.view`, `spainTax.ecbRates`, `russiaTax.cbrHistory` and the three calls of «Обновить всё»
exist; the balances come with the `cashflow.view` «Обзор» already reads.

## Not done

- The marks beside the balances and in «Настройки» stay: the line gathers them, it does not replace them.
- Accounts without any balance are not «stale»: there is nothing to refresh, the cards say «нет данных» as before.
- No reminder is sent when the data grows old.

## Checks

- `tests/ui-freshness/model.test.ts` — every source's states and words, the line, the steps of «Обновить всё», its
  result's words.
- `tests/ui-freshness/verify.mjs` — the stand: the line and its place, the unfolded sources, «Обновить всё» with one
  refusal (each call once, the money read again), the ways to «Банковские счета» and «ZenMoney», the fresh line, a
  failed read with «Повторить»; 1440 and 390 px.
