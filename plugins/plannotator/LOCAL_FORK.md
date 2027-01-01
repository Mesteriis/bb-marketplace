# Plugin provenance

Maintained repository: https://github.com/avm-bb/makosh-plannotator

Branch: `main`

Marketplace: [avm-bb/bb-marketplace](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/plannotator)

Upstream: https://github.com/patleeman/bb-plugins

Upstream directory: `packages/bb-plugin-plannotator`

Base revision: [d8edb695e07e665d0ee02e7449818d4309852cff](https://github.com/patleeman/bb-plugins/tree/d8edb695e07e665d0ee02e7449818d4309852cff/packages/bb-plugin-plannotator)

## Review upstream changes

Run the first command once in a fresh clone. Existing clones can check the URL with `git remote get-url upstream`.

```sh
git remote add upstream https://github.com/patleeman/bb-plugins.git
git fetch --no-tags upstream main
split=$(git subtree split --prefix=packages/bb-plugin-plannotator upstream/main)
git log --oneline HEAD.."$split"
git diff HEAD..."$split"
```

Review the split history before integrating it on a topic branch. Keep local changes and test the package before updating the marketplace.

## Import history

Imported into `bb-marketplace/plugins/plannotator` with git subtree. The upstream authors, licenses and notices are retained.
