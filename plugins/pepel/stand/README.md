# Popover stand

Renders the real footer pill and hotspot popover in headless Chromium, in the
named states of `states.mjs`, to check the UI and to compare pixels before and
after a refactor. Nothing it generates lives in the repository: both scripts
write to directories you pass.

## Build and shoot

```sh
stand/build.sh /tmp/pepel-stand            # copy of the plugin + bundles
stand/shoot.sh /tmp/pepel-stand /tmp/pepel-shots [state ...]
```

`shoot.sh` writes `<state>-<width>.png` for widths 1440, 1024 and 390 (light) and
`<state>-<width>-dark.png` for 1440 and 390. Open one state by hand with
`index.html#<state>,<light|dark>` in the build directory.

Needs the plugin's `node_modules` (`npm ci`), `bb` on PATH, and an esbuild:
`ESBUILD=/path/to/esbuild`, or one on PATH, or one in `~/.npm/_npx/*` (run
`npx esbuild --version` once to put one there). Without any, `build.sh` stops with one message. esbuild is
not a dependency of the plugin and `package.json` is not changed: `build.sh` edits
the copy's `package.json` only (`bb.app` -> `./stand.tsx`). Chromium
(`chrome-headless-shell` from the Playwright cache) must run outside the command
sandbox. The page's clock is frozen at 2026-12-19 12:00 UTC and Chromium runs with `TZ=UTC`
and `--lang=en-US`; animations, transitions and the caret are off. The same build therefore
gives byte-identical PNGs, which is what a before/after pixel comparison needs.

`build.sh` only writes into a directory that is new, empty, or marked `.pepel-stand` by an earlier
run, and refuses (touching nothing) the repository, anything inside it, a directory that contains it,
a non-empty directory it did not make, or a path whose parent does not exist. `shoot.sh` applies the same
repository rule to the shots directory, uses `CHROME=/path/to/chrome-headless-shell` if set, and exits 1
when a state's page showed the `stand-error` element or did not mount.

## Layout check

After a state settles, `index.html` measures the popover's sections (`data-pepel-area`: hero, places,
waiting, mains, metrics, episode, footer, and the column that holds the first three) and what they
draw, clipped by their clipping ancestors. A section that draws below its own box or outside the popover,
or two sections whose drawn extents meet, add `<pre id="stand-overlap">` listing them; `shoot.sh` dumps each
state at 1440, 1024 and 390 wide, prints `layout: <state> at <width>: <pairs>` and exits 1. The page also
holds a hidden `<pre id="stand-areas">`: JSON with, for the places, waiting and mains areas, each row as
`whole`, `cut` or `hidden`. A cut row inside its own box is allowed.

## Real and stubbed

Real: React, `HotspotPopover`, `FooterPill`, `useLimit()`, every component and the
built `app.css`. Stubbed (`runtime-shim.mjs`): the Plugin SDK (`useRpc`,
`useRealtime`, navigation), the host's icon set (only the glyphs the popover uses are
drawn) and the host's CSS variables (`index.html`). The RPC stub answers `limitStatus`
from the state, `overview` with an empty overview, and every other call with the same
status; `prioritySet` also applies the new priority. The sampler reading shown in the
CPU/memory part is the same in every state (`latestFor`).

## Cleanup view

A state with `view: "cleanup"` mounts the real `CleanupSection` instead of the popover; `cleanupPlan`
answers its `plan`, `cleanupApply` its `outcome`, and `clicks` (`{ text }` presses a button, `{ tick }`
ticks the row holding that text) walk it to the phase being shot. Its layout check flags anything drawn
wider than the section and a sideways-scrolling page. The stub's icon glyphs and `--destructive-foreground`
are approximations, so a ticked box shows a square and the red button's label is dark.

## Add a state

Add one entry to `STATES` in `states.mjs`: `{ status }` is the `limitStatus` answer
(`limitStatusSchema`); optional `rejects: { method: "message" }` fails a call, and
`click: "High"` presses that priority segment once after mount; `editLimit: true` presses the limit number once, opening its field. `test/stand-states.test.mjs`
checks every state against the schema; add the new name to its list.
