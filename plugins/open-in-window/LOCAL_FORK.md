# Plugin provenance

Maintained repository: https://github.com/avm-bb/bb-plugin-open-in-window

Branch: `main`

Marketplace: [avm-bb/bb-marketplace](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/open-in-window)

Upstream: https://github.com/csells/bb-plugins

Upstream directory: `plugins/open-in-window`

Base revision: [1c66e84c37dbd3f4a396d42dc55ac1a1bcf159a7](https://github.com/csells/bb-plugins/tree/1c66e84c37dbd3f4a396d42dc55ac1a1bcf159a7/plugins/open-in-window)

## Review upstream changes

Run the first command once in a fresh clone. Existing clones can check the URL with `git remote get-url upstream`.

```sh
git remote add upstream https://github.com/csells/bb-plugins.git
git fetch --no-tags upstream main
split=$(git subtree split --prefix=plugins/open-in-window upstream/main)
git log --oneline HEAD.."$split"
git diff HEAD..."$split"
```

Review the split history before integrating it on a topic branch. Keep local changes and test the package before updating the marketplace.

## Import history

The marketplace keeps the original branding and licensing.
