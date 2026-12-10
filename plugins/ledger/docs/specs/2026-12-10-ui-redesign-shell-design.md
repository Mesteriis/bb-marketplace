# Ledger UI redesign, part 1: the shell

Source: the owner's prototype of 10.12.2026 (`ledger-prototype.html` and seven mockups, 1440 × 1150, kept in the
thread storage of the plugin's main thread, not in the repository). Owner's decisions of 10.12.2026:

1. The layout and structure come from the prototype; the colours stay BB's theme tokens, light and dark.
2. Eight areas replace the 25 sections in the navigation; the old sections become sub-sections of an area and keep
   their present look until their own redesign.
3. Delivery in parts: the shell and «Обзор» first, then screen by screen, each compared with its mockup in a browser.
4. In the combined mode «Все» roubles and euros are shown as one sum in euros at the Bank of Russia rate, marked
   «в эквиваленте» (the summary only; tax calculations and books stay separate).

This document covers the shell. «Обзор» gets its own design note.

## Areas

| Area id | Title | Sub-sections (existing section ids), first is the default |
|---|---|---|
| `overview` | Обзор | `overview` |
| `inbox` | Inbox | `time` |
| `cashflow` | Cash Flow | `budget` |
| `work` | Работа и счета | `invoices`, `clients`, `contracts`, `expenses`, `close` |
| `finance` | Финансы | `personal`, `accounts`, `subscriptions`, `zenmoney`, `bank` |
| `taxes` | Налоги | `spainTax`, `irpf`, `tax`, `books`, `periods`, `quarter`, `archive`, `radar` |
| `documents` | Документы | `documents` |
| `settings` | Настройки | `backup`, `history`, `migration` |

Section ids, their titles and their routes (`/plugins/makosh-ledger/ledger/<section>`) do not change: links, the
context kept by the session and the screens themselves stay as they are.

## Regions and measurements (prototype CSS, 1440 wide)

| id | Region | Prototype | In Ledger |
|---|---|---|---|
| R1 | Side navigation | 224 wide; item 18 px icon, gap 11, padding 11 × 12, radius 8, weight 550, active 650 on a tinted ground; counter pill 11 px | BB's own side panel draws it (`experimental_sidebar`): eight buttons, the active area `aria-current="page"`. The brand block and the workspace card are BB's chrome and are not repeated |
| R2 | Top bar | 65 high, padding 0 × 28, bottom border; crumb «Ledger › area», muted + ink 550; actions gap 12 | `TopBar`: the crumb and «Новый счёт» (primary button, opens «Счета»). The region switch joins with «Обзор»; the search has no data behind it and is not drawn |
| R3 | Page head | margin-bottom 21; h1 27 px / 650 / −0.85 px / 1.2; subtitle 12.5 px muted | `PageHead`: h1 is the area title, the subtitle one line per area |
| R4 | Sub-navigation | card (radius 12, 1 px border), tabs 13 px / 550, active with a 2 px accent underline, padding 0 × 18, tab padding 14 × 0, gap 22 | `SubNav`: a `nav` «Подразделы» of buttons, `aria-current="page"` on the current one; shown when the section's title differs from the area's |
| R5 | Content | padding 25 × 28 × 34, max-width 1600 | the present screens, unchanged |

Tokens added to `theme.css` (roles, not hues): `--ledger-topbar-height: 65px`, `--ledger-page-gutter: 28px`,
`--ledger-title-area: 27px`, `--ledger-title-area-tracking: -0.85px`, `--ledger-subnav-gap: 22px`,
`--ledger-radius-card: 12px`. Colours come from the existing `--ledger-*` aliases of BB's theme.

## Rules the shell adds

- The heading of a page is the area's title; the section's own name follows it for a screen reader only («Налоги — IRPF»),
  the eye finds the section in the sub-navigation. `main` is labelled by this heading.
- The type scale gains one size: 27 px, the area's title (`--ledger-title-area`).
- The top bar is pinned to the pane's top. Anything a screen pins takes its offset from `--ledger-sticky-top`, which the
  shell sets to the bar's height (`tests/ui-shell/sticky.test.ts`).
- «One primary action» is counted per screen (`main`); «Новый счёт» of the top bar belongs to the shell.
- The prototype's 28 px gutters apply where the pane is wider than the column (1212 px and more); below that the screens
  keep the 16 px they were laid out with.

## Not built in this part

The region switch (with «Обзор»), the search, the counter on «Inbox», the drawers of the invoice editor and preview,
the «Что если» scenario panel, «Закрыть рабочий день». Each is listed in the delivery note until it is built.
