# Plugin provenance

Maintained repository: https://github.com/avm-bb/makosh-ru

Branch: `main`

Marketplace: [avm-bb/bb-marketplace](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/ru)

Upstream: https://github.com/nick8cyber/bb-addons

Upstream directory: `plugins/bb-plugin-ru`

Base revision: [48afc03bd2f9088a99df15577169639a5d49da81](https://github.com/nick8cyber/bb-addons/tree/48afc03bd2f9088a99df15577169639a5d49da81/plugins/bb-plugin-ru)

## Review upstream changes

Run the first command once in a fresh clone. Existing clones can check the URL with `git remote get-url upstream`.

```sh
git remote add upstream https://github.com/nick8cyber/bb-addons.git
git fetch --no-tags upstream main
split=$(git subtree split --prefix=plugins/bb-plugin-ru upstream/main)
git log --oneline HEAD.."$split"
git diff HEAD..."$split"
```

Review the split history before integrating it on a topic branch. Keep local changes and test the package before updating the marketplace.

## Import history

Imported into `bb-marketplace/plugins/ru` with git subtree. The upstream authors, licenses and notices are retained.
