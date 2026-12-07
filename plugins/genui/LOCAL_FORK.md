# Plugin provenance

Upstream: https://github.com/smsunarto/bb-plugins

Upstream directory: `plugins/genui`

Base revision: `fc12842e87495f2a6370dbc0d21893e49b27a258`

Maintained fork: https://github.com/Mesteriis/smsunarto-bb-plugins

Branch: `marketplace/genui`

Imported into `bb-marketplace/plugins/genui` with git subtree. Original branding and licenses are retained.

When Source Control is absent, Changes reads the reply thread's working tree
through Makosh Git's read-only threadChanges RPC. The file list, scoped
filters and snapshot use the same Changes view as the primary provider.

Reply blocks group source and clipboard actions under one disclosure. The code-work instructions group handoffs into summary, files and checks tabs, and ask agents to report findings and failures during the turn. BB renders native command rows.

A named argument a component does not take is a warning, not an error: the argument is dropped and the block renders, and check_ui lists compile warnings in a passing report. One stray argument (a `source:` on Estimate) used to replace the whole block by "This UI couldn't be rendered".

The gallery log fixtures (`gallery/data/logs/*.log`) are kept in git through `.gitignore` here, since the aggregate root ignores `*.log`. `vendor/instructions` tests use `node --test`, so vitest excludes `vendor/**` and `npm test` runs them as `test:vendor`.
