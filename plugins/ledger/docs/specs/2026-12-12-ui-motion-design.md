# Ledger UI: functional motion

Source: the owner's word of 12.12.2026 («добавляй функциональную анимацию и оптимизацию, тяжёлое в фон, периодические
задачи»), the first of three slices (M1 — motion; P1 — timings and caches; P2 — background work and its signal to the
open screen). This document is M1; it changes the interface only.

## The rule

Motion says what has just happened: something opened, a request is running, a sum changed. Nothing moves for
decoration.

| id | Rule |
| --- | --- |
| M-1 | Every animation and transition is inside `@media (prefers-reduced-motion: no-preference)`. An owner who asked for less motion gets the same information standing still. |
| M-2 | Durations and the curve are the theme's tokens: `--ledger-motion-fast` 120 ms, `--ledger-motion` 180 ms, `--ledger-motion-slow` 280 ms, `--ledger-motion-mark` 600 ms, `--ledger-motion-loop` 1200 ms, `--ledger-ease` `cubic-bezier(.2, 0, 0, 1)`. No literal time or curve in a movement. |
| M-3 | Only `opacity`, `transform` and the background of a highlight move: no geometry changes, so nothing is laid out again and what a screen pins stays pinned. |
| M-4 | Buttons and tabs change colour at once, as before (no transition on their colours); scrolling is not smoothed. |

## What moves

| What happened | What the owner sees | Where |
| --- | --- | --- |
| A request lasts longer than 300 ms | A 2 px line under the top bar and the words «Обновляется…» in a region a screen reader follows. A quicker request shows nothing. With less motion the line stands whole. | The client counts its requests in flight in one place (`src/adapters/bb/client/in-flight.ts`); the shell delays the line (`app-shell/busy.ts`); `TopBar` draws it. |
| A neighbour's sum changed while its subject stayed the same | The sum is marked for 600 ms: a highlight that fades, or one that stands and goes. | `nextChanged` / `useChanged` (`src/ui/kit/changed.ts`), `WatchedNearCard`. |
| A row was opened in the right column | Its card comes from the table's side in 180 ms; under the table on a narrow screen it appears. | `kit/detail-column.css`, `kit/data-table.css` |
| A question or the invoice sheet was opened | The dialog comes forward (180 ms), the sheet from its edge (280 ms), each with its backdrop. | `kit/dialog.css`, `invoice-sheet.css` |
| A message came | The plate appears in 120 ms. | `kit/notice.css` |
| A section was unfolded | The mark turns and the body appears, on the tokens. | `kit/disclosure.css`, `disclosure/disclosure.css` |

### A changed sum

The mark answers one question: «did this figure change under my eyes?» So it is never shown for the first figure, and
never when the owner chose another subject — another month, another contract. The subject of a neighbour's card is the
key its sums were **read for** (`readFor`), not the key the page asks for now: the sums of the previous month stay on
screen until the new ones come, and they must not be compared with them.

## Not done

- A sub-page does not appear when it is opened (drawn in the first build, taken out after its review): a page's content
  is swapped whole when a part finishes loading or another client is chosen, so the page blinked without a change of
  tab.
- Only the client's RPC calls count as a running request: the sign-in and direct downloads (the print, originals) show
  their own state as before.
- Bars of the charts and `<progress>` lines do not grow: a chart's column carries its label inside and a transform
  would squeeze it, and a native progress line has no part that moves without geometry.
- The figures of the pages themselves (`Metrics`) are not marked yet: they follow the owner's own choices. They get
  their subject with the slice that reads an open screen again after background work (P2).
- No shimmering placeholders: a loading part says «Загрузка…».

## Checks

- `tests/ui-motion/motion-css.test.ts` — the rules M-1…M-3 over every stylesheet of the plugin.
- `tests/ui-motion/changed.test.ts`, `tests/client/in-flight.test.ts`, `tests/client/transport.test.ts` — the logic of
  the mark and of the count.
- `tests/ui-motion/verify.mjs` — the stand, with motion and with less of it: the appearing sheet, the mark of a
  changed sum (and none for the first sum or the same sum), the line at 301 ms and none at 299 ms or for a quick request.
- The stand opens every other scenario with less motion (`tests/native-workspace/stand.mjs`): geometry and colours are
  read at rest.
