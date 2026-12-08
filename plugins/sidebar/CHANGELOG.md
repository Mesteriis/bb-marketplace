# Changelog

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
