# Plugin provenance

Upstream: https://github.com/smsunarto/bb-plugins

Upstream directory: `plugins/genui`

Base revision: `fc12842e87495f2a6370dbc0d21893e49b27a258`

Maintained fork: https://github.com/Mesteriis/smsunarto-bb-plugins

Branch: `marketplace/genui`

Imported into `bb-marketplace/plugins/genui` with git subtree and moved to `plugins/treadchat` on 2026-12-07.

Rebranding (the owner's decision of 2026-12-07, an exception to the rule that imported plugins keep their branding): the plugin is published as Makosh TreadChat, id `makosh-treadchat` (package `bb-plugin-makosh-treadchat`), CLI `bb treadchat`, gallery "TreadChat Gallery". It took the id of the earlier Makosh TreadChat thread-workspace plugin, which was deleted. Upstream authors, the Apache-2.0 license and notices are retained; the in-app `genui.*` API, the `ui`/`app` fences and the fork branch `marketplace/genui` keep their names.

When Source Control is absent, Changes reads the reply thread's working tree
through Makosh Git's read-only threadChanges RPC. The file list, scoped
filters and snapshot use the same Changes view as the primary provider.

Reply blocks group source and clipboard actions under one disclosure. The code-work instructions group handoffs into summary, files and checks tabs, and ask agents to report findings and failures during the turn. BB renders native command rows.

A named argument a component does not take is a warning, not an error: the argument is dropped and the block renders, and check_ui lists compile warnings in a passing report. One stray argument (a `source:` on Estimate) used to replace the whole block by "This UI couldn't be rendered".

The gallery log fixtures (`gallery/data/logs/*.log`) are kept in git through `.gitignore` here, since the aggregate root ignores `*.log`. `vendor/instructions` tests use `node --test`, so vitest excludes `vendor/**` and `npm test` runs them as `test:vendor`.

## Impromptu UI absorbed (2026-12-07)

Impromptu UI (upstream https://github.com/danielbachhuber/bb-plugins, directory `bb-plugin-impromptu-ui`, revision `f88fc03ef1c1ab5ee086fe255bd6947e05fa87e7`, MIT) was absorbed into this plugin on 2026-12-07 as the "Waiting for you" zone (`zone/`), the CLI `bb treadchat publish|state|hide|list` and the skills `treadchat-zone` and `refine-treadchat-zone`. Left out: the `command` action (and `shellQuote`), the change card ("commit, push and open a PR") with the `changes` field of items, related-entry buttons other than links, and thread seeding. Ported files are listed in `THIRD_PARTY_NOTICES.md`. The Impromptu UI plugin itself is not changed by this and is removed separately.

The Review button under agent replies is adapted from A2UI Live Cards (https://github.com/abenjamin765/bb-plugin-a2ui-renderer, MIT, abenjamin765, revision `da67715cfb964f4d13d41654cd48219ac2e0b331`); only the button, the turn's file listing and the file previews are taken, not the A2UI renderer.

## The 3D module is generated (0.6.1)

three.js and the Scene renderer (`ui/components/sceneWorld.ts` and what it imports) are not in `dist/app.js`: BB's app builder does not split imports, so they are bundled on their own into `generated/scene3d.ts` by `npm run vendor:scene3d`, served by `server.ts` at `/scene3d.js` and loaded by `ui/components/sceneModule.ts` when a Scene first shows. The way the video player is vendored is the same. After changing a file listed in `scripts/scene3d-inputs.mjs`, or the three version, run `npm run vendor:scene3d`; `generated/scene3d.test.ts` fails while the generated file is older than its sources.
