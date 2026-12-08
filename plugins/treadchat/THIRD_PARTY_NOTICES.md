# Third-party notices

## Impromptu UI

Files under `zone/` are ported from Impromptu UI (`plugins/impromptu-ui` in
https://github.com/danielbachhuber/bb-plugins, revision
`f88fc03ef1c1ab5ee086fe255bd6947e05fa87e7`), which is licensed under the MIT license.
Each ported file starts with a comment naming its original path. The `command`
action, `shellQuote` and the `changes` field of items are not ported.

Ported files:

- `zone/schema.ts` from `view/schema.ts`
- `zone/closing.ts` from `view/closing.ts`
- `zone/evidence.ts` from `view/evidence.ts`
- `zone/review.ts` from `view/review.ts`
- `zone/thread-prompt.ts` from `view/thread-prompt.ts`
- `zone/thread-environment.ts` from `view/thread-environment.ts`
- `zone/auto-open.ts` from `view/auto-open.ts`
- `zone/focus.ts` from `view/focus.ts`
- `zone/store.ts` from `view/store.ts` (the `command` result fields are dropped; states `staged` and `withdrawn`, the answer transitions and per-view publish bookkeeping are added)
- `zone/contract.ts` from `view/contract.ts` (methods renamed with the `zone_` prefix; `staged`/`unstaged`/`answered` calls are added)
- `zone/service.ts`, `zone/rpc.ts` and `zone/cli.ts` from `server.ts` (the publish, state, hide and list commands, the RPC handlers and the action handlers; the `command` action, related-entry buttons, thread seeding and the changes expansion are not ported, the provider setting is renamed `zoneProviderId`)
- `zone/banner.tsx` from `view/banner.tsx` (rows come from `zone/banner-logic.ts`; the view header, collapse per view and the "list" preview row are replaced by one "Waiting for you" list; a short question answers in its row)
- `zone/banner-logic.ts` from the row ordering helpers and `firstLine` of `view/banner.tsx`
- `zone/panel.tsx` from the `ViewTab` of `app.tsx` (the side panel; one `zone_*` RPC per button, thread seeding, related buttons and the new-thread dialog are not ported)
- `zone/view-panel.tsx` from `view/view-panel.tsx` (the changes block and the `command` confirmation are removed; a question block is added)
- `zone/list-panel.tsx` from `view/list-panel.tsx` (the `command` confirmation is removed)
- `zone/review-panel.tsx` from `view/review-panel.tsx`
- `zone/draft-editor.tsx` from `view/draft-editor.tsx`
- `zone/evidence-block.tsx` from `view/evidence-block.tsx`
- `components/ui/input.tsx` and `components/ui/coarse-pointer-sizing.ts` from `components/ui/` (the rest of Impromptu UI's `components/ui` has an equivalent in TreadChat or is not needed; `@danielbachhuber/bb-plugin-component-library` is not a dependency)
- `skills/treadchat-zone/SKILL.md` from `skills/impromptu-ui/SKILL.md` and `skills/refine-treadchat-zone/SKILL.md` from `skills/refine-impromptu-ui/SKILL.md` (commands renamed to `bb treadchat`, the `command` action and change-card guidance removed; the `ask_owner` question, blocking wait and Review button are added; each file carries a comment naming its original path)
- `zone/view.test.ts`, `zone/closing.test.ts`, `zone/evidence.test.ts` and `zone/thread-environment.test.ts` from the tests of the same names in `view/`

```
MIT License

Copyright (c) Daniel Bachhuber

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## A2UI Live Cards

The Review button under agent replies and its card are ported from A2UI Live Cards
(https://github.com/abenjamin765/bb-plugin-a2ui-renderer, revision
`da67715cfb964f4d13d41654cd48219ac2e0b331`), which is licensed under the MIT license.
Each ported file starts with a comment naming its original path. The A2UI renderer,
catalog, diagrams, team board, reply cards in place of the composer and the
`open_review` flow are not ported: only the button, the turn's file listing and the
file previews.

Ported files:

- `zone/review-button.tsx` from `app.tsx` (`ReviewButton`, and the card's file header, preview and Open button; the A2UI surface is replaced by a React card in the side panel, and the answer buttons send through `zone_turn_send`)
- `zone/turn-files.ts` from `server.ts` (`readTurn` and `openReview`: the turn's last agent message and changed files from `item/completed` events; paging past 100 events, the workspace and thread-storage confinement and the ten-file cap are added)
- `zone/file-preview.ts` from `file-preview.ts` (the picture type check by bytes and the binary check; the file is read through BB's confined file read, SVG is never a picture, and size caps differ)
- `zone/review-rules.ts` from `ask-card.ts` (the quote of the last paragraph holding a question) and `file-preview.ts` (the 40-line preview)

```
MIT License

Copyright (c) 2026 abenjamin765

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## three.js (bundled in generated/scene3d.ts)

`generated/scene3d.ts` holds the 3D module (`npm run vendor:scene3d`): three.js 0.186 and its addons (Line2, EffectComposer, UnrealBloomPass, GLTFLoader, HDRLoader and the passes they use), minified, with the plugin's own Scene renderer. three.js is MIT-licensed, copyright 2010-2025 three.js authors (https://github.com/mrdoob/three.js/blob/dev/LICENSE). It was already a dependency of the plugin; only where it is bundled changed.

## lucide icons (scripts/zone-harness/icons, test stand only)

The browser stand `scripts/zone-shot.mjs` draws nine icons of lucide-static 0.468.0 (ISC license, copyright Lucide Contributors; the license text is `scripts/zone-harness/icons/LICENSE-lucide`) where BB's own `Icon` draws them in the app. They are not part of the built plugin.
