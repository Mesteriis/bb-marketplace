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

## Rules

- Spain and Russia are never added up outside «Все»; every sum carries its currency.
- A figure the data cannot give reads «нет данных», its note says what to load; a partial sum says «не все счета».
- Every figure leads to its source (the envelope's target section).
- Reads only: the summary writes nothing.
