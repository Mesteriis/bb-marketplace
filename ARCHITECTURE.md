# Agent Icons

```mermaid
flowchart LR
  App[app.tsx] --> Overlay
  App --> Marks
  App --> Settings
  Overlay --> Store[Browser snapshot]
  Marks --> Store
  Marks --> Render[Render tree]
  Settings --> Render
  Render --> Allowlist
  Settings --> Contract[Shared RPC contract]
  Overlay --> Contract
  Server[server.ts] --> Contract
  Server --> CLI
  CLI --> State[IconStore]
  Server --> State
  State --> KV[BB KV]
  State --> Sanitize
  Sanitize --> XML
  Sanitize --> Allowlist
```

The UI receives trees. Server writes go through IconStore from both CLI and RPC.
The renderer checks the tree again. These checks protect different boundaries.
No app import bypasses the server to reach KV. No server import reaches into React.
The XML reader has one production caller. Keeping parsing separate from allowlist
policy makes both testable without a DOM. The snapshot store feeds multiple surfaces.

## Priorities

Non-merge touches through d8deb61 come from `git log --no-merges --format= --name-only`.
The contract changed three times. State, CLI, settings section and model changed twice
each. Break ties by the number of consumers and the effect of inconsistent results.

1. Settings and CLI independently filter and sort missing providers.
2. Snapshot construction materializes the same map three times and joins by position.
3. Reimport and CLI lookup duplicate name matching with accent sensitivity.
4. Upload and settings duplicate extension trimming, with different path and fallback rules.
5. Saving a set reads its icon collection twice for count and size.

## Evidence

Run `npm test` and `npm run build` per step and `npm run check` before merging.
All five new tests passed on d8deb61. Count all tracked text lines. Resolve local
imports including type edges and JS specifiers targeting TS or TSX, then topologically sort.

Two files must stay intact. npm ci consumes package-lock.json (5,429 lines) as one
generated tree. responsive-overlay.tsx (895 lines) is one of the BB UI components
vendored into `components/`, which AGENTS.md says to keep unchanged.

The refactor ran against SDK 0.6.132 while `bb plugin types --check` requested
0.6.255. PR #11 later pinned SDK 0.6.255 and its runtime shims, and knip 5.88.1;
`npm audit` reports 0 vulnerabilities.

| Step | Passing tests | Largest text | Above 500 | Static cycles |
|---|---:|---:|---:|---:|
| d8deb61 | 84 | 5476 | 2 | 0 |
| Calculate set count and size from the same icon list | 85 | 5476 | 2 | 0 |
| Reuse SVG filename trimming across upload and settings | 86 | 5476 | 2 | 0 |
| Use the same icon name lookup for CLI and reimport | 87 | 5476 | 2 | 0 |
| Read assigned icon references once per snapshot | 88 | 5476 | 2 | 0 |
| Share the missing provider list across settings and CLI | 89 | 5476 | 2 | 0 |
| Pin plugin SDK 0.6.255 and knip 5.88.1 (#11) | 89 | 5429 | 2 | 0 |

## Modules

| Path | Owns | Imports |
|---|---|---|
| app.tsx | Register overlay and provider marks | src/app/mark.tsx, src/app/overlay.tsx, src/app/registered-ids.ts, src/app/settings/settings-section.tsx, @get-bb/plugin-sdk/app |
| components/ui/button.tsx | Button | components/ui/motion.ts, lib/utils.ts, @radix-ui/react-slot, class-variance-authority, react |
| components/ui/card.tsx | Card | lib/utils.ts, react |
| components/ui/coarse-pointer-sizing.ts | Pointer sizing | — |
| components/ui/dialog.tsx | Dialog | components/ui/icon.tsx, components/ui/overlay-trigger.ts, components/ui/responsive-overlay.tsx, hooks/useBrowserDimmingModal.ts, lib/portal-scope.ts, lib/utils.ts, @radix-ui/react-dialog, @radix-ui/react-slot, react |
| components/ui/hooks/use-compact-viewport.tsx | Compact layout | components/ui/hooks/use-media-query.ts, react |
| components/ui/hooks/use-media-query.ts | Media queries | react |
| components/ui/hooks/use-pointer-coarse.ts | Pointer detection | components/ui/hooks/use-media-query.ts |
| components/ui/icon.tsx | SDK icon | @get-bb/plugin-sdk/app |
| components/ui/input.tsx | Input | components/ui/coarse-pointer-sizing.ts, components/ui/motion.ts, lib/utils.ts, react |
| components/ui/motion.ts | Transitions | — |
| components/ui/overlay-trigger.ts | Overlay trigger | lib/utils.ts, react |
| components/ui/responsive-overlay.tsx | Responsive modal | components/ui/hooks/use-compact-viewport.tsx, components/ui/hooks/use-pointer-coarse.ts, components/ui/overlay-trigger.ts, lib/portal-scope.ts, lib/utils.ts, @radix-ui/react-slot, react, react-dom |
| hooks/useBrowserDimmingModal.ts | Browser dimming | — |
| lib/portal-scope.ts | Portal attributes | — |
| lib/utils.ts | Class merging | clsx, tailwind-merge |
| server.ts | RPC and CLI wiring | src/server/cli.ts, src/server/state.ts, src/shared/contract.ts, src/shared/i18n.ts, @get-bb/plugin-sdk |
| src/app/mark.tsx | Provider mark | src/app/render-tree.tsx, src/app/store.ts, src/app/tint.ts, src/shared/builtin-icons.ts, src/shared/contract.ts, @get-bb/plugin-sdk/app, react |
| src/app/overlay.tsx | Snapshot refresh | src/app/registered-ids.ts, src/app/store.ts, src/shared/contract.ts, @get-bb/plugin-sdk/app, react |
| src/app/registered-ids.ts | Registration cache | src/shared/builtin-icons.ts, src/shared/contract.ts |
| src/app/render-tree.tsx | Tree rendering | src/shared/svg-allowlist.ts, react |
| src/app/settings/confirm-dialog.tsx | Confirmation | components/ui/button.tsx, components/ui/dialog.tsx, src/app/settings/model.ts, src/app/strings.ts, react |
| src/app/settings/icon-grid.tsx | Icon grid | components/ui/input.tsx, lib/utils.ts, src/app/strings.ts, react |
| src/app/settings/icon-picker.tsx | Icon selection | components/ui/button.tsx, components/ui/dialog.tsx, lib/utils.ts, src/app/mark.tsx, src/app/render-tree.tsx, src/app/settings/icon-grid.tsx, src/app/settings/model.ts, src/app/settings/tint-editor.tsx, src/app/store.ts, src/app/strings.ts, src/shared/builtin-icons.ts, src/shared/contract.ts, @get-bb/plugin-sdk/app, react |
| src/app/settings/model.ts | Upload and display logic | src/app/store.ts, src/app/strings.ts, src/shared/contract.ts, src/shared/i18n.ts, src/shared/limits.ts |
| src/app/settings/provider-row.tsx | Provider assignment | components/ui/button.tsx, src/app/mark.tsx, src/app/registered-ids.ts, src/app/settings/icon-picker.tsx, src/app/settings/model.ts, src/app/store.ts, src/app/strings.ts, src/shared/contract.ts, @get-bb/plugin-sdk/app, react |
| src/app/settings/sets-manager.tsx | Set administration | components/ui/button.tsx, components/ui/input.tsx, src/app/render-tree.tsx, src/app/settings/confirm-dialog.tsx, src/app/settings/model.ts, src/app/store.ts, src/app/strings.ts, src/shared/contract.ts, src/shared/i18n.ts, src/shared/limits.ts, @get-bb/plugin-sdk/app, react |
| src/app/settings/settings-section.tsx | Settings root | components/ui/button.tsx, components/ui/card.tsx, src/app/settings/model.ts, src/app/settings/provider-row.tsx, src/app/settings/sets-manager.tsx, src/app/strings.ts, src/shared/contract.ts, src/shared/i18n.ts, @get-bb/plugin-sdk/app |
| src/app/settings/tint-editor.tsx | Theme tint input | components/ui/button.tsx, components/ui/input.tsx, src/app/strings.ts, src/shared/contract.ts, react |
| src/app/store.ts | Browser state | src/shared/contract.ts, @get-bb/plugin-sdk/app, react |
| src/app/strings.ts | UI translations | src/shared/i18n.ts, react |
| src/app/tint.ts | CSS colour | src/shared/contract.ts |
| src/server/cli.ts | Command handling | src/server/state.ts, src/server/strings.ts, src/shared/builtin-icons.ts, src/shared/contract.ts, src/shared/i18n.ts, src/shared/limits.ts, @get-bb/plugin-sdk, node:fs/promises, node:path |
| src/server/sanitize.ts | SVG reduction | src/server/strings.ts, src/server/xml.ts, src/shared/i18n.ts, src/shared/limits.ts, src/shared/svg-allowlist.ts |
| src/server/state.ts | Serialized KV writes | src/server/sanitize.ts, src/server/strings.ts, src/shared/builtin-icons.ts, src/shared/contract.ts, src/shared/i18n.ts, src/shared/limits.ts, src/shared/svg-allowlist.ts, @get-bb/plugin-sdk |
| src/server/strings.ts | Server translations | src/shared/i18n.ts |
| src/server/xml.ts | XML parsing | src/shared/limits.ts |
| src/shared/builtin-icons.ts | Verified glyphs | — |
| src/shared/contract.ts | Schemas and shared selectors | src/shared/i18n.ts, @get-bb/plugin-sdk, zod |
| src/shared/i18n.ts | Locale and size text | src/shared/limits.ts |
| src/shared/limits.ts | Resource bounds | — |
| src/shared/svg-allowlist.ts | Tree validation | src/shared/limits.ts |
| test/cli.test.ts | CLI tests | test/helpers.ts, node:url, vitest |
| test/helpers.ts | Fake host and SVG builders | server.ts, src/shared/contract.ts, @get-bb/plugin-sdk/testing |
| test/language.test.ts | Locale tests | src/shared/i18n.ts, test/helpers.ts, vitest |
| test/mark.test.tsx | Mark tests | app.tsx, src/app/registered-ids.ts, src/app/store.ts, src/app/tint.ts, src/shared/contract.ts, @get-bb/plugin-sdk/testing/app, @testing-library/react, vitest |
| test/render-tree.test.tsx | Tree tests | src/app/render-tree.tsx, @testing-library/react, vitest |
| test/sanitize.test.ts | Parser tests | src/server/sanitize.ts, src/shared/svg-allowlist.ts, node:fs, vitest |
| test/settings.test.tsx | Settings tests | app.tsx, src/app/registered-ids.ts, src/app/settings/model.ts, src/app/store.ts, src/app/strings.ts, src/shared/contract.ts, @get-bb/plugin-sdk/testing/app, @testing-library/react, vitest |
| test/state.test.ts | Store tests | src/shared/limits.ts, test/helpers.ts, vitest |
| vitest.config.ts | Vitest discovery | vitest/config |

The pre-push hook and CI run package checks. icon-sets/build.sh uses the concepts list and pinned npm sources to rebuild standalone sets. Test fixtures are local files.

## Review against d8deb61

The settings model still exports fileBaseName at its original path. RPC schemas,
CLI commands, KV keys and the SVG allowlist are unchanged. The baseline install
reported three high and one critical npm audit findings. No dependency versions
changed. The host type check still reports the SDK mismatch above.
