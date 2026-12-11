# Ledger UI: the wide dashboard — pages that use the pane's whole width

Source: the owner's word of 11.12.2026 on a 3000 px pane («это должен быть dashboard, который адаптивно всё
располагает»; «переосмыслить страницы под эти вводные»; «в целом всё нравится, совмещай и реализуй»). Three layout
systems were drawn on three pages each (`design/ledger-wide-pages`, rows 1–3); the owner took all three combined. The
reference is the row «Итог» of that design: `final-overview.html`, `final-cashflow.html`, `final-invoices.html`, at
2560 and 1100 px. The data of the reference is synthetic.

## The system

Every page was one readable column (`--ledger-page-width`, 1156 px): figures, under them a table whose row unfolds
downwards, a form under the chart. The combined system keeps the blocks and the data and changes where they stand.

| id | Rule | From |
|---|---|---|
| S1 | Every page takes the pane's whole width. (Until the last slice a page joined a list, `src/ui/shell/wide.ts`, with the slice that laid it out; the list is gone.) | — |
| S2 | The centre is a grid of the page's own blocks: what stood one under another stands side by side. | system 1 |
| S3 | From 1500 px of the pane a right column appears. With a row chosen it shows the row's content and actions, and the table does not unfold; below 1500 px the row unfolds in place, as today. | system 2 |
| S4 | The same right column, under the chosen row: the neighbouring sub-pages of the area in a short form, each with «Открыть». Below 1500 px they go under the centre; the tabs stay at every width. | system 3 |
| S5 | «Обзор»: the tasks lie as a strip on top, the page stands in three columns. | systems 1 and 3 |

Breakpoints are the pane's (container queries), not the window's: below 700 px one column; 700–1499 px the
prototype's grids, as before; from 1500 px the wide layout.

## Slices

| Slice | Pages | State |
|---|---|---|
| W1 | The frame (S1) and «Обзор» (S5) | shipped, 3fad0017 |
| W2a | Cash Flow → «Прогноз» (S2–S4; the opened month of the plan in the right column) | shipped, 0d38d3a7 |
| W2b | Cash Flow → «Бюджет», «Конверты» (S2, S4) | shipped, d063fdfc |
| W3a | «Работа и счета» → «Счета»: the opened invoice's card in the right column (S2, S3) | shipped, 16e0277d |
| W3b | «Работа и счета»: the neighbours of «Счета» (S4) and the other tabs | shipped |
| W4 | «Финансы», «Налоги» | this change |
| W5 | Inbox, «Документы», «Настройки»; the list of S1 becomes every section and goes away | this change |

## W1: the frame and «Обзор»

| id | Region | Reference («Итог · Обзор», 2560 px) | In Ledger |
|---|---|---|---|
| F1 | Frame | the content from the side panel to the pane's edge, 28 px gutters | `data-wide` on the app root for a section of `wide.ts` lifted `--ledger-page-width` (since W5 the token is `none` for every section). The top bar follows. |
| O1 | Tasks | a strip of tiles on top: the count first, the title, the hint | the card «Требует внимания» without its frame; a row is a tile, at most 460 px wide, the count in 27 px first, no chevron. One component, the same buttons and names. |
| O2 | Figures | the left column: the four figures one under another, «Свободно сейчас» first and larger | `.ledger-summary-figures` as one column; the first figure in 40 px (`--ledger-figure-wide`). Order and texts unchanged. |
| O3 | Ahead | the middle column: «Прогноз остатка» over «Счета и поступления» | the two cards in one column, 14 px apart; the chart 300 px high (160 px in the prototype's grid). |
| O4 | Money | the right column: «Счета и накопления» with the goal | the same card, the whole height of the page's body. |
| O5 | Columns | .9 : 1.35 : 1.35 | `grid-template-columns` of `.ledger-summary`; the wrappers of the prototype's two rows dissolve (`display: contents`) so a column packs on its own. |

Not in W1, and said so in the hand-over: the composition of «Свободно» inside the first figure (stays behind «Состав
суммы»); the accounts grouped by country with a sum per country (the combined money of «Все» carries no country on a
line); the region switch and the rate line on the right of the page head.

No server change, no new read. Below 1500 px of the pane «Обзор» is what it was: the prototype's grid and its
proven ratios (1.48, 1.9, 1.35, 14 px).

## W2a: «Прогноз»

| id | Region | Reference («Итог · Cash Flow», 2560 px) | In Ledger |
|---|---|---|---|
| P1 | Columns | the centre and a right column of 460 px, 14 px apart, on one level; the tabs and the region switch above both | `.ledger-plan-region` in two columns from 1500 px of the pane; the right column sticks under the top bar. |
| P2 | Centre | the three figures in a row; the chart 7 : 5 with «Что если»; the plan the centre's whole width | the same blocks; the chart 300 px high. Below 1500 px the prototype's 1.9 : 1 stays. |
| P3 | Opened month | a card on the right with the month's name, its end and every source of its numbers; the row marked in the plan; the table does not unfold | «Выбранный месяц»: the month's sources (and the scenario's beside them), «Закрыть»; nothing opened — a line saying how to open one. Below 1500 px the card is not shown and the row unfolds in the table, as before. The sources are written twice in the page, one of the two always hidden. |
| P4 | Neighbours | «Бюджет» and «Конверты» under the opened month, each with «Открыть» | `NearCard` (`src/ui/shell/near.ts`): «Бюджет» — what stays free of the current month and the lines that give it (`budget.month`); «Конверты» — the region's free money and the three figures of «Обзор» (`cashflow.view`). They follow the region's switch. A reserve without data leaves «Свободно» too large: the card says «Не вычтено (нет данных): …» beside the sum, as «Обзор» does. Below 1500 px they stand under the plan, two in a row from 700 px. |

Two more reads on the page (`budget.month`, `cashflow.view`), each the neighbour screen's own; a failed one names itself in
its card and does not stop the forecast. No server change.

Not in W2a: the months as a list on the left (system 2); a month chosen by default; «Что если» in the right column.

## W2b: «Бюджет» and «Конверты»

Both pages already stood their two regions side by side. They join the sections laid out for the whole width and get
the frame of a page with neighbours, `WidePage` (`src/ui/shell/wide-page.ts`): the page in the centre, the neighbours in
a 460 px column 14 px away from 1500 px of the pane, under the page (two in a row from 700 px) below.

| id | Page | Neighbours | Source |
|---|---|---|---|
| B1 | «Бюджет» | «Прогноз»: Spain's first dip (its sum in the error ink) or, without one, the nearest goal; Russia's dip and goal as lines. The light read knows nothing else, so the card never says «провала нет»: with neither it shows a dash and the way to the forecast. | `forecast.card` |
| B2 | «Бюджет» | «Конверты»: Spain's free money with «На счетах» and the reserves, and Russia's free money in roubles as a line of its own; «Не вычтено (нет данных): …» beside either sum that lacks a reserve. Two sums, never one. | `cashflow.view` |
| C1 | «Конверты» | «Бюджет месяца» — the card that stood under the regions (it carries the forecast's nearest goal and first dip too) moves beside them. No new read. | as before |

After the review of W2b: the neighbours of «Бюджет» are read again after every change made on the page (a goal, a count
of cash, a transfer to the wallet), so two different numbers never stand side by side; each carries «сейчас» by its
title, since the budget may be turned to a past month; a second region's sum (Russia's free money, Russia's dip) is a
second sum of the card in its own ink, not a line of the first; the budget's regions stand side by side from 960 px of
its own width, so they do not fall one under another on the narrowest wide pane.

Not in W2b: the budget's and the envelopes' own blocks re-arranged inside a region; a chosen category or envelope in the
right column (S3) — these pages have no row that unfolds.

## W3a: «Счета»

The reference is «Итог · Счета». The invoice's card is not a list of numbers: it holds the draft's form, the rate's
form, the prints and the actions with their dialogs. Written twice with one copy hidden, as the month of «Прогноз» is,
it would keep two states. So here the script places it: `useOwnWide` (`src/ui/shell/pane-width.ts`) measures the
screen's own width, and the card is written once — in the table's row below 1444 px (the 1500 px pane less the page's
gutters), in the right column from there. A page that keeps the readable column is never wide, whatever the pane.

| id | Region | Reference | In Ledger |
|---|---|---|---|
| I1 | Columns | the centre and a 460 px column, 14 px apart, on one level | `.ledger-settlements[data-wide]`; the column sticks under the top bar. |
| I2 | Opened invoice | a card on the right: the number, the sum, the rest and the state, then the lines, the moves, the documents and the actions; the row marked; the table does not unfold | «Карточка выбранного счёта»: the same card as in the row, under a head with «Закрыть» and the three figures. Nothing opened — a line saying how to open one. A polite live region. |
| I3 | Tables | «Счета договора» 7 : 5 with «Взаиморасчёты» | side by side from 1900 px of the screen (the centre is then 1426 px); one under another below. |
| I4 | Editing | — | While a draft is being changed the card keeps its place: a pane resized across the threshold does not throw the typed lines away. |

Below 1444 px of the screen nothing changes: the card unfolds in the table. No server change, no new read.

After the review of W3a: a right column (here, on «Прогноз» and under `WidePage`) is never higher than the pane it
sticks in and scrolls by itself, so the last action of a long card is reached without the page's end; the live region is
the card's head, not the whole card; the year's panel above the settlements, not laid out for the width yet, keeps the
readable column (`.ledger-readable`).

Not in W3a: the neighbours «Месяц договора» and «Расходы и компенсации» (W3b); the contracts as a list on the left.

## W3b: the rest of «Работа и счета»

Every tab of the area joins the sections laid out for the whole width. No reference was drawn for these tabs: the
rules S2–S4 are applied to the blocks each page already had.

| id | Page | On a wide pane | In Ledger |
|---|---|---|---|
| R1 | «Счета» | the year's invoices in the centre, above the settlements; the right column starts on their level and holds the opened invoice's card and, under it, «Месяц договора» and «Расходы и компенсации» | `SettlementsScreen` takes `lead` and `near`; one frame in every state, so the year's panel keeps its place and its state while the settlements load. The column that sticks and scrolls is `.ledger-settlement-side`. Below 1444 px of the screen the neighbours stand under the settlements, two in a row from 700 px. |
| R2 | «Расходы и компенсации» | the table in the centre; «Месяц договора» and «Счета» in a 460 px column | `WidePage` |
| R3 | «Закрытие месяца» | the steps in the centre; «Месяц договора», «Счета», «Расходы и компенсации» in the column | `WidePage` |
| R4 | «Месяц договора» | its own side column 460 px wide, 14 px away; «Ближайшие сверки» beside the chart, 7 : 5 | `overview.css`, from 1444 px of the screen |
| R5 | «Клиенты» | the list 320 px; in the card the client's money (figures, debt, invoices) beside what the client is (requisites, projects, Jira, settlements), equal | two wrappers that dissolve (`display: contents`) below 1444 px of the screen |
| R6 | «Договоры» | in a contract's card the terms and the series beside the versions and the rates, 5 : 7 | the same way |

The neighbours (`src/ui/overview/near-model.ts`, `src/adapters/bb/app-shell/work-near.tsx`) are three cards from one
read, the month's own (`workspace.overview` of the chosen contract and the context bar's month), written as «Месяц
договора» writes it:

| Card | Sum | Lines |
|---|---|---|
| «Месяц договора» | the month's receipts | the expenses, the difference; expenses in another currency (never added); receipts waiting for the bank's reconciliation |
| «Счета» | what the client owes on the contract by the register; an advance is named an advance | an advance not set off; a debt in another currency |
| «Расходы и компенсации» | the month's expenses in the contract's currency | what waits for compensation, by currency; other currencies; general expenses not shared |

A part that was not read says «нет данных» and the reason, never a zero. Without a chosen contract with settlements
there are no neighbours and the page is the centre alone.

A page changes what its neighbours show (a linked payment, a saved expense). The page's calls are counted
(`usePageActivity`) and the neighbours are read again 300 ms after they settle, the old sums staying on screen until
the new ones come: two different numbers never stand side by side. One more read per burst of the page's activity; no
server change.

After the review of W3b: the card «Счета» does not count the invoices waiting for payment — that count came from
another read, made when the page opened and for a period of its own, and would stand stale beside the fresh debt; a
card holds what one read gives. A scenario holds that a page left alone asks the server nothing more: the neighbours'
read does not start the page's reads again.

Not in W3b: neighbours on «Клиенты» and «Договоры» (they show every contract of the client, a neighbour is one
contract's month); the steps of the close as a strip; a chosen expense in the right column; the side column of «Месяц
договора» made sticky.

## W4: «Финансы» and «Налоги»

The fourteen tabs of the two areas join the sections laid out for the whole width. Most of them are a table with its
filters and take the width as they are: a long description of an operation is read whole, a nine-column table does not
squeeze. Three pages change their layout (S2, S4):

| id | Page | On a wide pane | In Ledger |
|---|---|---|---|
| T1 | «Налоги» → «Сводка» | the figures, the calendar and the reserve in the centre; «Отчётность и бухгалтерия» — the area's sections, each with «Открыть» — in a 460 px column 14 px away, on the figures' level | `tax-home.css`, from 1500 px of the pane; the grid's last row takes what the column needs beyond the centre |
| T2 | «Налоги Испании» | the parts of the 303 (devengado, deducible, resultado, información adicional) side by side, 28 px apart: a casilla's sum stands by its name | `spain-tax.css`: two in a row from 1444 px of the screen, all four from 1900 px |
| F1 | «Подписки» | the two countries side by side, 28 px apart | `subscriptions.css`, from 2200 px of the screen: each table has nine columns and needs 1100 px |

«Личные финансы» → «Итоги» already stood its two countries side by side.

Not in W4: a chosen row in the right column (S3) for the tables whose rows unfold — the operations of «Личные финансы»,
a subscription's card, an account's card; it is one mechanism for all of them and a slice of its own. Neighbours in a
short form (S4) on the other tabs of the two areas: the sums they would show come from the heavy reads of «Конверты»
and of each screen, one more read per tab; «Сводка» carries the way to every section of «Налоги» instead.

## W5: Inbox, «Документы», «Настройки» — and the end of the list

The last five sections take the pane's whole width, so the list of S1 has nothing left to tell apart: `wide.ts`, its
test and `data-wide` on the app root are gone, and `--ledger-page-width` is `none` in the theme. (Ledger's own shell,
drawn where BB gives no workspace, keeps its own limit of 1376 px: `ledger-shell.css`.) A new section is wide from its first day; `tests/ui-wide-pages/verify.mjs` names every
section and fails for one that scrolls sideways or keeps a column.

| id | Page | On a wide pane | In Ledger |
|---|---|---|---|
| N1 | Inbox → «Очередь» | the queue and «Встречи к разбору» side by side under the figures; without meetings the queue keeps the whole width | `inbox.css`, from 1500 px of the pane |
| N2 | «Время и встречи», «Документы», «Резервные копии», «История» | the tables and the cards as they are, the whole width («Резервные копии» already stood its two cards side by side) | — |

After the review of W4 and W5: with the whole width a warning ran as one line across the pane and a form's field
stretched to a thousand pixels. On a pane from 1500 px a plate (`notice.css`) is at most 140 characters wide and a field
of a form (`field.css`) at most 360 px, a wide one 760 px; below 1500 px both are what they were.

Not in W5: the same things as in W4 — a chosen row in the right column for the tables whose rows unfold (time entries,
the documents' archive, the history) and neighbours in a short form.

## W6: a table's opened row in the right column

S3 for the tables of the kit. `DataTable` unfolded a row's form or explanation under the row at every width. A screen
now opts in by standing its table inside `DetailColumn` (`src/ui/kit/detail-column.tsx`): from 1444 px of the screen's
own width the opened row's content stands as a card in a 460 px column 14 px from the table, the table does not unfold
and the row is marked; below, the row unfolds in place, as before. `DataTable` finds the column by itself; a table
outside a `DetailColumn` is what it was.

| id | Rule | In Ledger |
|---|---|---|
| D1 | The content is drawn once, by the script: under the row or in the column. | `RowDetail` hands the row's content to the column through a context; no portal (the plugin has no `react-dom` of its own), so the content reads the contexts above the column. |
| D2 | While a row is open its place is kept: a pane resized across the border does not throw a half-filled form away. | the open rows are counted; the measured width is taken only with none open |
| D3 | A pane narrowed with a row open keeps the column; the table that no longer fits scrolls inside the centre and never runs under the column. | `overflow-x: auto` on the centre only in that state (`data-kept`): a wide screen's centre is no scroll area of its own, so what the page pins — the bar of the chosen operations — stays pinned to the page (review of W6) |
| D4 | The column sticks under the top bar, is never higher than the pane and scrolls by itself. | as the other right columns |
| D5 | Empty, the column says how a row is opened; opening one is said aloud once, without the card's text. | a hint; a status line for assistive technology |

The first screen: «Личные финансы» → «Операции» — «Разметить» opens the operation's sphere, category and actions in
the column «Выбранная операция».

After the review of W6: the operations read again with a row open (a filter changed) keep the row in the column — held
by the scenario. Left as they are: the card stands after the whole table in the reading order, so the keyboard reaches
its form past the rows, and the button still says «expanded»; the status line does not tell one opened operation from
the next.

Not in W6: the other tables whose rows unfold — rules and categories of «Личные финансы», a subscription's card (its
two countries already share the width), expenses and time entries (their pages carry neighbours in the right column;
whether the opened row joins that column is its own decision), the archive, the history. Each is one wrapper and its
own look at the screen.

## W7: the column's keyboard, its name, and more tables

The column of W6 after the owner's word of 11.12 («действуй»): what its review left, and the tables that are cards
rather than small confirmations.

| id | Rule | In Ledger |
|---|---|---|
| K1 | A card says whose it is: the row is far from it on a wide screen. | `TableRow.detailTitle` — the card's heading, its name for assistive technology and the announcement («25.11.2026 · Nómina: открыто в колонке справа от таблицы»), so one opened row is told from the next |
| K2 | A row opened from the keyboard takes the focus to its card: Tab goes on into the form, not through the rest of the table. A pointer leaves the focus where it was. | the focus moves only when the opener is `:focus-visible` |
| K3 | Escape in a card gives the focus back to the control that opened it, and the card stays; a card closed with the focus in it gives the focus back too. | the opener is remembered per card |
| K4 | The page's neighbours (S4) stand in the same column, under the opened row; on a narrow screen under the table, two in a row from 700 px. | `DetailColumn` takes `near`; the column that sticks and scrolls is `.ledger-detail-side` |
| K5 | What stands in the centre is laid out by the centre's width, not the page's. | the centre is a query container |

Screens: «Личные финансы» → «Правила» (the rule's form and the preview of «Применить к прошлым»; «Выбранное правило»);
«Подписки» (the subscription's card; «Выбранная подписка») — its two countries stand side by side from 2200 px of the
tables' own width, a page of 2674 px, and one under another beside the column below that; «Расходы и компенсации» (the
expense's form and its compensation; «Выбранный расход») with «Месяц договора» and «Счета» under it in the same column.

A small confirmation or a one-field form stays under its row at every width: the rename of a category, the
confirmation in the documents' archive, the task of a time entry or a meeting.

After the review of W7: a dialog opened from a card keeps its Escape — the card's handler lets a key coming from a
dialog pass and never cancels the key, it only follows it. Left as they are: a second row opened while the focus stands
in the first card has no remembered opener; a row that left the table on save leaves the focus on the page; one of two
cards closed is announced by the name of the one that stays.

Not in W7: the tables of «Налоги» whose rows unfold (classification, reconciliation, periods, the quarter's export),
the payroll, the close of a month — each needs its own look at the screen.

## W8: neighbours on «Клиенты», «Договоры», «Финансы» and «Налоги»

S4 for the tabs that had none (the owner's word of 11.12, «действуй»). A card is a neighbour's own read, taken after the
page's own calls have been quiet for 300 ms and again after every burst of the page's activity (`useQuietRead`,
`usePageActivity`); the page's frame is `WidePage`, or the column of the page's opened row where it has one.

| id | Tabs | Neighbours | Read |
|---|---|---|---|
| G1 | «Клиенты» | «Месяц договора», «Расходы и компенсации» of the chosen contract — not «Счета»: the client's card says the debt itself | `workspace.overview`; read again after a change of the registry |
| G2 | «Договоры» | «Счета», «Месяц договора», «Расходы и компенсации» of the chosen contract | the same |
| G3 | «Банковские счета», «ZenMoney», «Банковская сверка» | «Личные финансы», «Подписки» | `personal.summary` of the context bar's month, `subscriptions.list` |
| G4 | «Личные финансы» | «Подписки» | `subscriptions.list` |
| G5 | «Подписки» | «Личные финансы», in the column of the opened subscription | `personal.summary` |
| G6 | «IRPF», «Налоговое планирование», «Книги», «Периоды», «Квартальный пакет», «Архив AEAT», «Фискальный радар» | «Налоги Испании» | `spainTax.quarter` of today's quarter — the one the screen opens on |

The cards (`src/ui/personal/near-model.ts`, `src/ui/subscriptions/near-model.ts`, `src/ui/spain-tax/near-model.ts`):

| Card | Sum | Lines |
|---|---|---|
| «Личные финансы» | Spain's difference of the month | income, expenses; another currency of the country; Russia's difference as a second sum in roubles |
| «Подписки» | what the subscriptions take in the next thirty days, the first country and sphere | the other countries and spheres, each in its currency; what is in doubt apart |
| «Налоги Испании» | the quarter's result of the 303 as the screen says it («к уплате», «a compensar», «не считается») | casillas 27 and 45, whether the quarter's data are complete, the deadline |

No card adds countries or currencies, and none counts what the core does not give: there is no «Банковские счета» card —
the list gives a balance per account, and a sum of them would be the screen's own. «Сводка» and «Налоги Испании» carry no
card: the digest holds the way to every section, the 303 is the page itself. Without the archive right there are no
neighbours; a contract's neighbours need a contract with settlements.

The count of a page's finished calls lives outside its render (`usePageActivity` is a small store, `Watching` draws
what follows it): only the neighbours are drawn again by it. Drawn again after every call, a screen that reads whenever
it is drawn read in a circle — the scenario caught it on «Архив AEAT». The pages of W3b use the same store.

After the review of W8: `WidePage` is the same frame with neighbours and without — only the aside comes and goes — so
a page keeps its place in the tree and what it holds (an opened card, a tab, a half-filled form) when a contract with
settlements is chosen or left. In «Личные финансы» a further currency of the second country is a line of its own, not
dropped. In «Налоги Испании» a casilla the quarter does not hold is not written as a zero; a casilla's value is said by
the screen's own function. Left as they are: a sum to pay carries no accent; the card's quarter is today's by UTC, as
the screen's own; the cards add reads — one per card on a tab's opening and after each burst of its activity.

On «Клиенты» the card's two columns now need 1444 px of the screen beside the neighbours' column — a pane of 1974 px.

## Checks

- `tests/ui-overview-summary/verify.mjs`, 2560 px, both themes, with a task waiting: the page's width (the pane less
  the gutters), the figures as one column, three columns on one level, the tasks above them, the invoices 14 px under
  the forecast, the right column to the page's edge, the first figure in 40 px, no clipped sum, the text scale; with
  the seed's money: the chart 300 px high at 2560 px and 160 px at 1440 px.
- The prototype's grid at 1440, 1163 and 390 px: the assertions of stages A1–B, unchanged.
- The guards `ui-frame`, `ui-density`, `ui-scroll`, `ui-money`, `ui-context`, `ui-areas`.
- W2a — `tests/ui-budget/near-model.test.ts`: the neighbours' sums and lines by literals, «Не хватает», «нет данных».
  `tests/ui-plan/verify.mjs`: at 1440 px the month unfolds in the table and the card is hidden; at 2560 px the right
  column is 460 px wide, 14 px from the centre, on its level and to the page's edge, the chart 1.4 of «Что если» and
  300 px high, the plan the centre's width; the opened month in the card with its sources and the row marked; the
  neighbours' sums from the seed (2 500,00 € free, 500,00 € left of the month); «Закрыть»; «Открыть» leads to «Бюджет»,
  which says the same sum.
- W2b — `tests/ui-shell/wide-page.test.ts`: the frame with and without neighbours. `tests/ui-budget/near-model.test.ts`:
  «Конверты» of both regions and «Прогноз» of the light read by literals — a dip, a goal without a dip, neither.
  `tests/ui-budget/verify.mjs` and `tests/ui-cashflow/verify.mjs`: the neighbours under the page at 1440 px; at 2560 px
  the column 460 px wide, 14 px away, on the page's level, the regions side by side, no horizontal scroll; on «Бюджет»
  the cards' texts and sums from the seed (900,00 € short of 300,00 € in the wallet and a rent of 1 200,00 €).
- W3a — `tests/ui-shell/pane-width.test.ts`: the threshold by literals. `tests/ui-settlements/verify.mjs`: at 1280 px
  the card in the table and no column; at 1800 px the column 460 px wide, 14 px away, on the centre's level, the table
  not unfolded, the row marked, the card's figures (2 500,00 €) and its own actions and moves; at 2560 px the two tables
  side by side; «Закрыть» empties the column and unmarks the row; back at 1280 px the column is gone.
- W3b — `tests/ui-overview/near-model.test.ts`: the three cards by literals — sums, an advance, another currency, «нет
  данных». `tests/ui-work-wide/verify.mjs` on the native stand, 2560 px: the page's width; on «Счета» the year's
  invoices in the centre, the column 460 px wide, 14 px away and on the centre's level, the neighbours under the card and
  their sums from the seed (5 490,00 € received, one receipt waiting); a second receipt linked on the page makes them
  10 490,00 € without a reload; the previous month shows 1 340,00 € of expenses; «Открыть» leads to «Месяц договора»,
  which says the same sum; its side column, the chart 1.4 of «Ближайшие сверки»; the client's and the contract's cards
  in two columns; the neighbours of «Расходы и компенсации» (the debt 2 800,00 €) and of
  «Закрытие месяца». The borders: a pane of 1500 px has the column and the two-column card, 1499 px has neither. At
  1440 px the neighbours under the page, two in a row; at 390 px one column, nothing sideways. On «Счета», «Расходы и
  компенсации» and «Закрытие месяца» a page left alone for 1,5 s makes no call.
- W4 and W5 — `tests/ui-wide-pages/verify.mjs`: every section by name at 2560 px and at the border pane of 1500 px —
  the pane less its gutters (2283 and 1444 px), nothing sideways. `tests/ui-tax-home/verify.mjs`: at 2560 px the area's sections in a column 460 px wide,
  14 px from a centre of 1809 px and on the figures' level; at 1440 px under the calendar. `tests/ui-spain-tax/verify.mjs`:
  the four parts of the 303 in a row, 550 px each, 28 px apart; two in a row on the border pane; at 1440 px one under another.
  `tests/ui-subscriptions/verify.mjs`: the countries side by side at 2560 px, one under another on a screen of 2199 px.
  After the review: on «Налоги Испании» at 2560 px every plate is under 1 300 px wide (the page's width at 1440 px); the
  three filters of «Подписки» are 360 px each.
- W6 — `tests/ui-personal/verify.mjs`, 2560 px: the empty column's hint; «Разметить» puts the operation's panel into the
  column 460 px wide, 14 px from the table and on its level, the table not unfolded, the row marked, the status line;
  a category chosen in the panel survives the pane narrowed to 1440 px, where the table scrolls inside the centre and
  does not run under the column; closed and opened again there, the row unfolds in the table and there is no column.
  After the review: at 2560 px the centre is no scroll area (`overflow` visible), in the kept state it scrolls sideways;
  a filter changed with the row open leaves it in the column.
- W7 — `tests/ui-personal/verify.mjs`, 2560 px: the card's heading and name, the announcement with the operation's name;
  a click leaves the focus on the button; Enter on the focused button takes the focus to the card, Tab goes into its
  form, Escape returns to the button with the card open; the rule's form in «Выбранное правило», the table not unfolded.
  `tests/ui-subscriptions/verify.mjs`: the card in a column 460 px wide, 14 px away; the countries one under another at
  2560 px (tables of 1809 px), side by side at 2200 px of the tables and not at 2199 px. `tests/ui-work-wide/verify.mjs`:
  the expense's form in «Выбранный расход» with the neighbours under it in the same column, the table not unfolded.
  After the review: a dialog opened from the subscription's card in the column closes on Escape and the card stays.
- W8 — `tests/ui-near/finance-tax.test.ts`: the three cards by literals — two countries, a second currency, nothing in the
  month, what is in doubt, a result to pay, to compensate and not counted. `tests/ui-wide-pages/verify.mjs`: which
  neighbours each tab carries, by name, 460 px wide at the page's right edge, and none where none belong.
  `tests/ui-work-wide/verify.mjs`: the contract's month (10 490,00 €) beside «Клиенты», the debt (2 800,00 €) beside
  «Договоры», both pages quiet when left alone; the card's two columns from a window of 2195 px. `tests/ui-subscriptions/verify.mjs`:
  beside «Личные финансы» 214,98 € with 128,00 € and 9,50 € in doubt; beside «Подписки», under the column's hint,
  November by the seed — 268,87 € spent, −299,00 ₽ apart. `tests/ui-personal/verify.mjs`: nothing expected, in words.
  `tests/ui-spain-tax/verify.mjs`: beside «Книги» the quarter's −21,00 € a compensar with its lines; «Открыть» leads back.
  Every tab with neighbours, left alone for 1,2 s, makes no call.
