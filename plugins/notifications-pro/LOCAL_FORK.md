# Plugin provenance

Upstream: https://github.com/kr3t3n/bb-plugin-notifications-pro

Upstream directory: `.`

Base revision: `ad13908a0ac803a9a3961e24fa68cdc91be9d6d0`

Maintained in [avm-bb/bb-marketplace](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/notifications-pro) on `main`. Track upstream changes with `upstream-notifications-pro`.

Imported into `bb-marketplace/plugins/notifications-pro` with git subtree. The upstream authors, licenses and notices are retained.

## Local changes

Kept on top of the base revision; re-apply them when merging a newer upstream.

- `record` RPC accepts `source: "external"` with optional `sourceLabel` and
  `href` (internal `/plugins/...` route only). Foreign text is cleaned and
  shortened on entry. Extras live in the new table `notification_external`;
  the original `notifications` table is unchanged.
- Desktop toast for `external` records on the realtime `recorded` event,
  switched by `osNotifications` and the new `sourceExternal` setting.
- Click in the center and Web Push open `href` when present.
- New files: `src/external.ts`, `src/external-toast.ts` and their tests,
  `src/record-external.test.ts`. Touched: `server.ts`,
  `src/useNotificationEngine.ts`, `src/NotificationCenter.tsx`,
  `src/desktop-alerts.ts`, `README.md`, `package.json` (description).
- `notification_external` is the last statement of `bb.storage.migrate`
  (append-only; keep new statements after it). Rolling back to the upstream
  build leaves `source: "external"` rows that its schema rejects, so `list`
  would fail; only a manual `DELETE` of those rows fixes it.
- `sourceLabel` and `href` are rejected for non-`external` sources; the RPC
  does not authenticate callers (as before).
- `server.ts` `writeMutedLabels`: `settings.set` is called through a narrow cast
  (absent from the pinned SDK 0.4.8 typings, which made `tsc` fail upstream);
  behaviour is unchanged, KV stays authoritative.
- Package version 0.2.0.
- `package.json`: added `check` script (`tsc --noEmit && vitest run`), as the repository rules expect.
