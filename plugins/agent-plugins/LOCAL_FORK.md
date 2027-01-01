# Plugin provenance

Maintained repository: https://github.com/avm-bb/makosh-agent-plugins

Branch: `main`

Marketplace: [avm-bb/bb-marketplace](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/agent-plugins)

Upstream: https://github.com/patleeman/bb-plugins

Upstream directory: `packages/bb-plugin-agent-plugins`

Base revision: [7c571582d2c94f557a99be391a5946e992ce546a](https://github.com/patleeman/bb-plugins/tree/7c571582d2c94f557a99be391a5946e992ce546a/packages/bb-plugin-agent-plugins)

## Review upstream changes

Run the first command once in a fresh clone. Existing clones can check the URL with `git remote get-url upstream`.

```sh
git remote add upstream https://github.com/patleeman/bb-plugins.git
git fetch --no-tags upstream main
split=$(git subtree split --prefix=packages/bb-plugin-agent-plugins upstream/main)
git log --oneline HEAD.."$split"
git diff HEAD..."$split"
```

Review the split history before integrating it on a topic branch. Keep local changes and test the package before updating the marketplace.

## Import history

Imported into `bb-marketplace/plugins/agent-plugins` with git subtree. The upstream authors, licenses and notices are retained.

## Local changes

- CLI `bb agent-plugins enable|disable <id> <serverId> [--json]`: queue a request for the named action. Confirm it in BB. The local host transport, idle shutdown, catalog cache and runtime timeouts are retained.
