# Ledger UI redesign, part 3: «Cash Flow» — the forecast as a screen of its own

Source: mockup `02-cash-flow.png` of the owner's prototype and its CSS. The prototype's «Cash Flow» is the 12-month
forecast with «что если» — in Ledger today the tab «Прогноз» of «Бюджет». Everything it shows already exists
(`forecast.view` with a scenario); this part gives it the prototype's layout and a place of its own. No server change,
no change of a calculation.

| id | Region | Prototype | In Ledger |
|---|---|---|---|
| F1 | Place | the area «Cash Flow» opens on it | a new section «Прогноз» (`forecast`), first in «Cash Flow»: «Прогноз», «Бюджет», «Конверты»; no context bar; `…/ledger/forecast`. The tab «Прогноз» leaves «Бюджет» («Месяц», «Цели» stay) |
| F2 | Region | «Все / Испания / Россия» in the top bar | a `Segmented` «Испания / Россия» on the screen: a scenario belongs to one region, and the forecast adds nothing across them |
| F3 | Three figures | grid of three cards: «Свободно сегодня», «Прогноз на конец периода», «Эффект сценария» | «Свободно на начало» (the forecast's opening, its composition in the note), «Прогноз на конец периода» (the base end at the horizon), «Эффект сценария» (the scenario's end less the base's; «—» without a scenario) |
| F4 | Chart | card `1.9fr`, horizon «Месяц / Квартал / Год», the figure with a tag, base and scenario lines, a legend | kit `LineChart` with a second line; the figure is the scenario's end when one is counted (tag «Сценарий»), else the base's (tag «Прогноз») |
| F5 | «Что если» | card `1fr` beside the chart: fields, «Сбросить», «Пересчитать», the scenario's result | the fields Ledger already has (receipts, a one-off cost, a goal's contribution, the exchange), «Посчитать», «Сбросить»; under them the scenario's end and its difference; «Сценарий только считается и не сохраняется.» |
| F6 | Plan | table «План движения денег» by month | the 12 months' table with the sources of every figure, as today |

The notices of the forecast (no receipts data, a dip, taxes not counted) stay above the chart, unchanged. Text sizes on
the scale `[11, 12, 13, 15, 20, 22, 27, 33]`.
