# Ledger: timings, caches and background work

Source: the owner's word of 12.12.2026 («добавляй функциональную анимацию и оптимизацию, тяжёлое в фон, периодические
задачи»). Three slices: M1 — motion (`2026-12-12-ui-motion-design.md`); P1 — timings and the slow reads (this
document); P2 — background work and its signal to the open screen (added here with its slice).

## What was measured

The live plugin's reads, through the owner's session, reads only: almost all take 2–60 ms. Three stood out:
`forecast.view` and `forecast.card` (about 310 ms each; «Обзор» reads the card and counted the whole forecast for two
figures) and `accounts.transfers` (145–200 ms). BB tells only the plugin's total (the longest handler 19,8 s) — not
which call it was.

## The rules

| id | Rule |
| --- | --- |
| S-1 | No answer changes: every read answers byte for byte as before. Closed and filed periods are not counted again; a read writes nothing. |
| S-2 | A cache keeps the core's answer for one data version (`dataVersion`) and day, as `cashflowState` does; a failed count is not kept; requests that come meanwhile wait for the same count. |
| S-3 | A pure function that is slow is made quick itself, not cached: its answer then never depends on when it was asked. |
| S-4 | The timings hold names and times only — never an input or an answer. |

## P1

### Timings (`diagnostics.timings`)

Every owner's call passes one door (`composition/owner-rpc.ts`): there it is measured by the method's name. The
schedules are registered through one door too (`background/schedules.ts`) and measured as «фон: имя». The times are
kept in memory since the plugin started (`core/diagnostics/timings.ts`): count, sum, the longest, the last, the failed.
A call of a second or longer is said in the plugin's log by name and time. «Конфигурация Ledger» shows the thirty
longest under «Диагностика», closed until asked for.

A call refused before its handler (no session, an input that does not pass) is not a call of the handler and is not
measured.

### The forecast: one count per data version and day

`createForecast` keeps what both reads build on — the gathered data, each region's input and its forecast without a
scenario. `forecast.view` waits for the tax deadlines and keeps that count; `forecast.card` takes it when it is there
and otherwise counts without waiting, as before, keeping its own count only once the deadlines were counted. A scenario
is counted beside the kept base and is never kept.

### The transfer suggestions

`suggestTransfers` compared every debit with every credit. It now looks the credits up by currency and sum, in the
order they were tried in, so the pairs are the same and the count does not grow with debits × credits. Not cached:
suggestions are read inside the transactions that confirm them, and a cache filled there would outlive a rollback.

### The door in front of the host's API

The schedules are measured by a door in front of `bb` (`background/schedules.ts`), not by a copy of it: a proxy over an
empty object that reads everything from the host when asked and replaces `background.schedule` only. A copy by spread
would lose what a host keeps on its prototype and freeze what appears after the load (`bb.sdk`); a proxy over the host
itself could not answer differently for a frozen host.

### Known limits (after the review)

- The data version does not go back when a transaction is rolled back: a forecast counted inside a write that is then
  rolled back would be kept. Nothing counts the forecast inside a write today; the cashflow's cache has the same limit.
- The kept forecast is one object for every answer: a reader inside the plugin must not change it in place.
- Only the owner's calls and the schedules are measured, not timers or background services.

### Not touched

The other reads (2–80 ms); `periods.view` and `periods.check` (55–80 ms) are the next ones if they are felt.

## P2

### The warming

`background/warm.ts` runs the reads the first «Обзор» waits for — the cashflow (with the tax deadlines) and the forecast —
one after another, giving the turn to waiting requests between them. One warming at a time; a failed step is said in the
log by its number and does not stop the next. It runs five seconds after the plugin starts, after a schedule's run that
changed the data, and when the day turns. It is measured as «фон: прогрев». Its steps are the services' own reads:
what such a read keeps for itself (a parsed payslip, the labels of new operations) the warming keeps too, a little
earlier than the owner's first read would; no answer changes. The warming after the start is a background service
(`warm-start`), so BB takes its delay away with the plugin when it is unloaded.

The warming counts **as the owner does**. Some counts take data by the rights of the session that asks (the cashflow's
«К возмещению» takes the expenses a client owes only with the right to expenses); outside a session that part would be
empty, and the empty count would be kept and shown. So the warming runs inside `owner.asOwner` — the plugin's own
work, counted in full. Found by the probe on a copy of the live base (180,00 € missing from «К возмещению») and pinned
by `tests/background/server.test.ts`. The counts that build on that part — the cashflow, the tax deadlines of
the budget, the forecast — are now kept by data version, day **and** the key of those rights (`rights`): a count made
with fewer rights is never shown to a reader with more, nor the reverse. Every owner's session carries every right
today (`server.ts`), so no session can be restricted and that case has no test of its own; the path that did happen —
the warming, then the owner — has.

### The signal

Every schedule passes the one door (`background/schedules.ts`); around its job `changeSignal` compares the data version
before and after. If it moved: the warming, then `bb.realtime.publish("ledger:data", { source, at })` — the job's name
and the time, nothing of the data (every connected client of BB receives it). A job that wrote nothing is silent. A
sync that wrote only its own state (ZenMoney's timestamp) did move the version — the caches are counted anew anyway —
and is told.

`day-rollover` runs every hour (`1 * * * *`): the day is the registry's time zone's, the cron the server's. On a new day
it warms the caches and signals; within a day it does nothing.

Not signalled: the owner's own calls (the screen that wrote reads itself) and writes made by an agent's tool outside
a schedule.

### The open screen

`useLiveSignals` (the page) hears «ledger:data» and a connection that came back (it may have missed a signal) and
moves the plugin's one count (`client/live.ts`): the first signal at once, those within the next two seconds as one
more when they end. Screens that only read follow the count — «Обзор» (the money, the forecast, the budget card),
«Конверты», the taxes' summary, the forecast and budget neighbours, every neighbour's card: they read again quietly,
what is on screen stays until the answer comes and stays if that read fails. Screens with forms, tables with chosen
rows and the settings are not read again. A signal that comes while a screen's first read still runs starts nothing:
that read is the fresh one. A host without BB's realtime hooks keeps the page and hears no signals.

Known limits (after the review): two open Ledger panes read twice for one signal; a ZenMoney sync writes its own state
on every run, so every run warms and signals; the day is remembered at the load, so a registry time zone that arrives
later gives one more warming.

## Checks

- `tests/forecast/cache.test.ts` — one count for two reads, the card from the view's count, a write and another day
  count anew, a failure is not kept, a scenario leaves the base.
- `tests/accounts/transfers-speed.test.ts` — the pairs equal the plain rule's on fixed pseudo-random bases with taken
  and rejected pairs; 8 000 operations within 60 ms of CPU time.
- `tests/diagnostics/*.test.ts` — the store, the stopwatch (a warning from 1000 ms, none at 999), the real server
  (names and numbers only, a schedule's run, the session), the table's words.
- `tests/ui-official-rates/verify.mjs` — «Диагностика» in the settings at 1280 and 390 px.
- `tests/background/*.test.ts` — the signal (after the warming, once, also after a job that failed having written),
  the warming (in turn, one at a time, a failed step), the real server: the day's turn, a ZenMoney sync, a schedule with
  nothing to do, no write by the warming.
- `tests/client/live.test.ts` — the count: at once, a burst as one more, a new window after it.
- `tests/ui-live/verify.mjs` — the stand: a screen that only reads is read again in place, a burst is two reads, a
  returned connection, a neighbour's changed sum marked, a screen with forms left alone, nothing read without a signal.
- A copy of the live base (read with `sqlite3 -readonly … .backup`): fourteen reads, three passes each, on the build
  before and after — every answer equal, no write.
