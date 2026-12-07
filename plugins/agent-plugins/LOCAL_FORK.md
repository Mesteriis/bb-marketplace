# Plugin provenance

Upstream: https://github.com/patleeman/bb-plugins

Upstream directory: `packages/bb-plugin-agent-plugins`

Base revision: `7c571582d2c94f557a99be391a5946e992ce546a`

Maintained fork: https://github.com/Mesteriis/patleeman-bb-plugins

Branch: `marketplace/agent-plugins`

Imported into `bb-marketplace/plugins/agent-plugins` with git subtree. Original branding and licenses are retained.

## Local changes

- CLI `bb agent-plugins enable|disable <id> <serverId> [--json]`: queue a request for the named action. Confirm it in BB. The local host transport, idle shutdown, catalog cache and runtime timeouts are retained.
