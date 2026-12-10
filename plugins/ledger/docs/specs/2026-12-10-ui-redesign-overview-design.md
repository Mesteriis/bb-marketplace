# Ledger UI redesign, part 2: «Обзор»

Source: mockup `01-dashboard.png` of the owner's prototype of 10.12.2026 and its CSS. Decisions of the owner: the layout
of the prototype, the colours of BB's theme; in the combined mode «Все» roubles and euros are shown as one sum in euros
at the Bank of Russia rate, marked «в эквиваленте»; tax calculations and books stay separate.

«Обзор» today is two things on one page: the owner's money by region («Кешфлоу») and one contract's month. The prototype
shows a summary of all the money. The part is delivered in stages, each one installable:

| Stage | What the owner gets | Data |
|---|---|---|
| A1 | The summary on top of «Обзор»: four figures, the forecast of free money with a horizon switch, the accounts with the goal; a region switch «Испания / Россия» | `cashflow.view`, `forecast.view`, `forecast.card` — all exist |
| A2 | «Все» in the region switch: one sum in euros «в эквиваленте» | needs the Bank of Russia euro rate of the day from the server (a new read) |
| B | «Требует внимания» and «Счета и поступления» | questions of ZenMoney, suggested transfers, findings of the periods, reviews of contracts; the invoices list |
| C | The contract's month moves to «Работа и счета»; the blocks the summary replaced leave «Обзор» | present screens |

Until stage C the present blocks of «Обзор» stay below the summary, unchanged.

## A1: regions and measurements (prototype CSS, content 1160 wide)

| id | Region | Prototype | In Ledger |
|---|---|---|---|
| S1 | Region switch | segmented control, 3 px inset, buttons 5 × 11, 12 px / 550, the chosen one on the paper with a soft shadow | kit `Segmented` (a radio group); «Испания», «Россия» in A1 |
| S2 | Four figures | grid `1.48fr 1fr 1fr 1fr`, gap 14; card padding 15 × 17, min-height 127, radius 12; label 12 px / 550 with a 14 px icon; value 28 px / 650 / −1.1 px (the first card 33 px, success ink, a composition bar 5 px high under it); note 11 px muted | «Свободно сейчас» (envelope `free`), «На счетах» (`accounts`), «Ожидается по счетам» (`receivable`), «Резервы и обязательства» (`taxes` + `social` + `subscriptions` + `credit`); «нет данных» is never shown as zero |
| S3 | Forecast | card padding 17 × 19 × 13; title 14 px / 650, caption 11 px; horizon switch «Месяц / Квартал / Год»; figure 25 px / 650 with a tag; a line chart with a soft area, 5 grid lines, month labels; legend 11 px | `forecast.view`, the base rows of the region: the opening and the months' ends; horizon 1, 3 or 12 months |
| S4 | Accounts and the goal | rows 9 × 0 with a 33 px badge, title 12 px / 600, note 11 px, the sum right; the goal: title, per cent, a 6 px bar, «saved of target» | the balance lines of the region; the goal of `forecast.card` |

Type sizes follow BB's scale with one addition: 33 px for the first figure (`--ledger-figure-hero`); the other figures
use 27 px, the forecast's figure 22 px, card titles 15 px, tags and notes 11 px. Colours: the existing `--ledger-*` roles.
Icons of the cards come from the adapter (the host's icons); `src/ui` receives them as nodes.

## A2: «Все» — one sum in euros «в эквиваленте»

The owner's decision of 10.12.2026: in the combined mode roubles and euros are shown as one sum in euros at the Bank of
Russia rate, marked «в эквиваленте»; taxes and books stay separate. Nothing is stored and no calculation changes: the
sum is made on the screen from the two regions' own figures.

- The switch reads «Все / Испания / Россия»; «Все» is chosen at opening, as in the prototype.
- The rate is the Bank of Russia's official euro rate Ledger already keeps as history (rates history slice). A new read
  `russiaTax.eurRateToday {}` answers `{ today, rate: { setOn, value, nominal } | null }`: the last rate set on today or
  before that the history holds, inside its covered span and not older than the bank's longest break (14 days); `null`
  otherwise. No network, no write, no table created by the read.
- Under the switch one line says the rate and its day: «Рубли пересчитаны в евро по курсу ЦБ РФ на 09.12.2026: 91,2345 ₽
  за 1 €. Суммы в эквиваленте; налоги и книги считаются раздельно.» Without a rate: «Курса ЦБ РФ нет: сводная сумма
  недоступна. Обновите курсы ЦБ в «Настройках».» — and every figure that needs roubles reads «нет данных».
- A figure of «Все» is Spain's sum plus Russia's converted with `rubToEur` (half a cent up, the sign kept); its note names
  both parts in their own currencies. A side without data makes the figure «нет данных», never a partial sum.
  «Ожидается по счетам» is Spain's: invoices are counted there.
- The forecast of «Все» adds the two regions' month ends, the roubles at today's rate (said in its caption); a month one
  side cannot count has no value.
- The accounts and the goals of «Все» are both regions' rows, each in its own currency, not converted.

## B: «Требует внимания» and «Счета и поступления»

No new server code: every figure comes from a read that exists. The layout becomes the prototype's: the forecast with
«Требует внимания» beside it (`1.9fr / minmax(280px, 1fr)`), under them «Счета и поступления» with «Счета и накопления»
(`1.35fr / 1fr`). In «Россия» there are no invoices: «Счета и накопления» takes the row.

«Требует внимания» lists what waits for the owner's decision, one row a source, only sources with something to do:

| Row | Count | Opens |
|---|---|---|
| «Вопросы ZenMoney» | `zenmoney.view` → `decisions` | «ZenMoney» |
| «Переводы между своими счетами» | `accounts.transfers` → `suggested` | «Банковские счета» |
| «Расхождения периодов» | `periods.check` → `findings` | «Периоды» |
| «Строки сухого режима» | `periods.view` → `dryCount` | «Периоды» |
| «Оценки договоров» | `contractReview.pending` → `items` | the first contract's review |
| «Сроки комплектов» | `contractActions.pending` → `items` | the first contract |
| «Очередь радара» | `radar.summary` → laws and opportunities in the queue | «Фискальный радар» |

A tag says the total («7 задач»); nothing to do — «Всё разобрано.»; a source that failed keeps its row with «не удалось
прочитать» and no count; sources still loading are said once. The card does not depend on the region switch.

«Счета и поступления»: «Получено в <месяце>» — the payments the settlements register posted from the first day of the
month through today (`settlements.moves` of each client with invoices, `turnover.paidMinor`), euros; other currencies
are listed beside in their own. «Ожидается» — the cashflow's «Ожидаемые поступления по счетам» (0,00 € without a debt).
Under them the three latest invoices that are not drafts: the client and the number, the day, the state («Оплачен» —
nothing left to pay; «Оплачен частично»; «Ждёт оплаты»; «Аннулирован»; «нет данных об оплате» when the register has no
rest) and the sum in the invoice's currency. «Все счета» opens «Счета».

## C: «Обзор» is the summary alone

The blocks that stood under the summary move, unchanged, to sections of their own; nothing is recalculated or renamed inside them.

| Block | Was | Becomes |
|---|---|---|
| The summary (A1, A2, B) | top of «Обзор» | all of «Обзор»; no context bar above it |
| The regions' envelopes, the year's tax target, «Бюджет месяца» | «Обзор», under the summary | section «Конверты» (`cashflow`) of the area «Cash Flow», after «Бюджет»; no context bar |
| The contract's month with the client, the contract and the month; without a contract — the notices of reviews and deadlines, the radar card, the last events | «Обзор», at the bottom | section «Месяц договора» (`month`) of «Работа и счета», after «Счета»; the context bar as before |

«Свободно сейчас» gets the prototype's link «Состав суммы», which opens «Конверты». Addresses: `…/ledger/cashflow`,
`…/ledger/month`; `…/ledger` stays «Обзор». 27 sections in 8 areas.

## Rules

- Spain and Russia are never added up outside «Все»; every sum carries its currency.
- A figure the data cannot give reads «нет данных», its note says what to load; a partial sum says «не все счета».
- Every figure leads to its source (the envelope's target section).
- Reads only: the summary writes nothing.
