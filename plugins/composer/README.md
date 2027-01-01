# Makosh Composer

CSS layer that redraws BB's input area: a single shelf for the cards above the field, a quiet action row, the “…” menu as a dropdown with icon, label and hint, and a quieter bottom line. Behaviour and menu contents are BB's and the plugins' own.

## Git and installation

The [avm-bb](https://github.com/avm-bb) organization maintains this version. The [plugin source](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/composer) is on the `main` branch of [bb-marketplace](https://github.com/avm-bb/bb-marketplace).

If you have not added the `mesteriis` marketplace yet, run this once.

```sh
bb marketplace add git:github.com/avm-bb/bb-marketplace@main
```

Install the plugin from that marketplace.

```sh
bb plugin install makosh-composer@mesteriis
```

## Styles

- `app.css` — all rules, behind `:root[data-mc="on"]`; parts are switched off through `data-mc-off`.
- `app.tsx` — sets those two attributes from the settings; renders nothing.
- `src/core/settings.ts` — the settings → attributes mapping (pure, tested).
- Selectors come from BB's own composer markup; usage notes are in `skills/composer/SKILL.md`. `stand/` holds a static approximation of the input area and `shoot.sh` for headless screenshots.

Check: `npm run check`. Build: `npm run build`.

Conflict: turn off Beautiful Chat's `promptBar`, `mergedBanners` and `minimizeWhileRunning` while this plugin is on.
