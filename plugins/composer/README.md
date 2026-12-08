# Makosh Composer

CSS layer that redraws BB's input area: a single shelf for the cards above the field, a quiet action row, the “…” menu as a dropdown with icon, label and hint, and a quieter bottom line. Behaviour and menu contents are BB's and the plugins' own.

- `app.css` — all rules, behind `:root[data-mc="on"]`; parts are switched off through `data-mc-off`.
- `app.tsx` — sets those two attributes from the settings; renders nothing.
- `src/core/settings.ts` — the settings → attributes mapping (pure, tested).
- Reference selectors come from BB's own composer markup; `docs` of the layer are in `skills/composer/SKILL.md`.

Check: `npm run check`. Build: `npm run build`.

Conflict: turn off Beautiful Chat's `promptBar`, `mergedBanners` and `minimizeWhileRunning` while this plugin is on.
