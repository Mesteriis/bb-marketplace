# Changelog

## 0.4.9 - 2026-12-31

- Инструменты и инструкции не добавляются в карточки Империума.

## 0.4.8 - 2026-12-08

- Align the plan arrow and the actions button of a thread card to its right edge:
  their glyphs now end where the counters and the status badge above them end.

## 0.4.7 - 2026-12-08

- Now and Snoozed leave out threads the user hid with "Скрыть" (or whose project
  is hidden) instead of only dimming them; a hidden thread that is still running
  stays, as in the project catalog. The Now tab had ignored the hidden list since
  the flat catalog replaced the project trees (2026-11-23).

## 0.4.6 - 2026-12-08

- Draw no horizontal rule between thread groups in the list; spacing alone
  separates them.

## 0.4.5 - 2026-12-08

- Remove the answer-speed figure ("tok/s") and its `speed` setting: it moves to
  Makosh Composer, which owns the row under the input. Sidebar adds nothing to
  the composer area.

## 0.4.4 - 2026-12-08

- Move the answer-speed figure ("83 tok/s") out of the composer action row into
  the row under the composer (project, branch, mode, context), through
  `experimental_threadContextSegment`. The action row keeps room for the other
  plugins; the figure is quiet (12.5 px, muted, `tabular-nums`) and is not drawn
  until there is a speed. Measurement and the `speed` setting are unchanged.
