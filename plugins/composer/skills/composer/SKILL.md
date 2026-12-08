---
name: composer
description: Makosh Composer settings and what its CSS layer changes in BB's input area. Use when the input area looks wrong or a part of the restyle must be switched off.
---

# Makosh Composer

Settings (plugin settings page): `enabled` (master), `shelf`, `actions`, `menu`, `footer`, `motion`. All default to on.
They set `data-mc="on"` and `data-mc-off="<parts>"` on `<html>`; with the master off no attribute is set and no rule applies.

Conflicts: Beautiful Chat's `promptBar`, `mergedBanners`, `minimizeWhileRunning` restyle the same nodes; keep them off.

Limits: the “…” menu exists in the DOM only while open, so a count badge on the “…” button itself cannot be drawn by CSS. With three plugin action groups or fewer BB shows no “…” and the buttons stay inline.
