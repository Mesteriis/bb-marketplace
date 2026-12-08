---
name: composer
description: Makosh Composer settings and what its CSS layer changes in BB's input area. Use when the input area looks wrong or a part of the restyle must be switched off.
---

# Makosh Composer

Settings (plugin settings page): `speed` (answer speed in the bottom line; independent of the master switch), `enabled` (master), `shelf`, `actions`, `menu`, `footer`, `motion`. All default to on.
They set `data-mc="on"` and `data-mc-off="<parts>"` on `<html>`; with the master off no attribute is set and no rule applies.

Conflicts: Beautiful Chat's `promptBar`, `mergedBanners`, `minimizeWhileRunning` restyle the same nodes; keep them off.

The `menu` part styles both dropdowns: the “+” menu (`role=menu`, `aria-label="Prompt actions"`; hints from each item's `aria-description`) and the “…” overflow.

Limits: the “…” menu exists in the DOM only while open, so a count badge on the “…” button itself cannot be drawn by CSS. With three plugin action groups or fewer BB shows no “…” and the buttons stay inline.

The answer speed is drawn by an app overlay (not a composer action, which would take one of BB's three inline places): it portals the figure into the right group of `[data-follow-up-composer-footer]`, only when exactly one thread composer and one input area are on screen. BB has no footer slot; if its footer markup changes the figure silently disappears.
