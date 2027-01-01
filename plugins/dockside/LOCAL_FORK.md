# Plugin provenance

Maintained repository: https://github.com/avm-bb/makosh-dockside

Branch: `main`

Marketplace: [avm-bb/bb-marketplace](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/dockside)

Upstream: https://github.com/MateoCerquetella/bb-plugins

Upstream directory: `plugins/dockside`

Base revision: [e8736f3858d0a544b70573ddbc92db0291faed53](https://github.com/MateoCerquetella/bb-plugins/tree/e8736f3858d0a544b70573ddbc92db0291faed53/plugins/dockside)

## Review upstream changes

Run the first command once in a fresh clone. Existing clones can check the URL with `git remote get-url upstream`.

```sh
git remote add upstream https://github.com/MateoCerquetella/bb-plugins.git
git fetch --no-tags upstream main
split=$(git subtree split --prefix=plugins/dockside upstream/main)
git log --oneline HEAD.."$split"
git diff HEAD..."$split"
```

Review the split history before integrating it on a topic branch. Keep local changes and test the package before updating the marketplace.

## Import history

The marketplace keeps the original branding and licensing.
