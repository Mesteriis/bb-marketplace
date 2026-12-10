# Ledger UI redesign, part 4: «Налоги» — the area's first page

Source: mockup `07-taxes.png` of the owner's prototype. The prototype's «Налоги» is a digest: what is set aside, what is
to pay, what is paid, the nearest obligations, how the reserve covers them, and the ways to the reporting sections.
Everything on it is read from `cashflow.view` (the year's tax target of model 130, «Отложить в этом месяце», the lines of
the envelope «Налоги»); nothing is calculated anew and nothing is written.

| id | Region | Prototype | In Ledger |
|---|---|---|---|
| T1 | Place | the area «Налоги» opens on it | a new section «Сводка» (`taxHome`), first in «Налоги»; no context bar; `…/ledger/taxHome` |
| T2 | Tag | «Оценка требует проверки» | «Оценка, ждёт PBA» — every tax figure is an estimate until the gestoría confirms the regime |
| T3 | Three figures | «Зарезервировано», «Прогноз к уплате», «Уплачено за год» | the autónomo accounts' money up to what is needed (`setAside.reservedMinor`); «К уплате до конца года» of model 130 (`taxTarget.dueMinor`); the advances paid (`paidMinor`, «нет данных об уплате» while not known), other tax payments said apart in the note |
| T4 | «Календарь обязательств» | rows of the models with a sum, a state and «Детали» | the lines of the envelope «Налоги»: the quarters of model 130 not paid, due or accruing, with their deadlines, and the IVA line; «Детали» opens «Конверты» (the tax target) or «Налоги Испании» (IVA) |
| T5 | «Покрытие резерва» | per cent, a bar, «Отложено / Ожидается / Запас» | the per cent of what is owed already on the autónomo account, «Отложено», «Нужно к сроку», «Просрочено» when there is any, «Откладывать в месяц», and the sentence of «Отложить в этом месяце» |
| T6 | «Отчётность и бухгалтерия» | rows with «Открыть» | the sections of the area, each with a line of what it holds |

Spain only: Russia's line («Налогов нет: НДФЛ удерживает работодатель.») stands under the figures as a note. Text sizes on
the scale `[11, 12, 13, 15, 20, 22, 27, 33]`.
