# Plugin provenance

Maintained repository: https://github.com/avm-bb/makosh-skills

Branch: `main`

Marketplace: [avm-bb/bb-marketplace](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/skills)

Upstream: https://github.com/gpambrozio/bb-plugins

Upstream directory: `skills`

Base revision: [85cae74ab60bd1598d99f70cff18207cea526287](https://github.com/gpambrozio/bb-plugins/tree/85cae74ab60bd1598d99f70cff18207cea526287/skills)

## Review upstream changes

Run the first command once in a fresh clone. Existing clones can check the URL with `git remote get-url upstream`.

```sh
git remote add upstream https://github.com/gpambrozio/bb-plugins.git
git fetch --no-tags upstream main
split=$(git subtree split --prefix=skills upstream/main)
git log --oneline HEAD.."$split"
git diff HEAD..."$split"
```

Review the split history before integrating it on a topic branch. Keep local changes and test the package before updating the marketplace.

## Import history

Imported into `bb-marketplace/plugins/skills` with git subtree. The upstream authors, licenses and notices are retained.

Skills opens from the composer's + menu instead of a button with a count in the action row (the owner's decision of 2026-12-08). `app/composer-button.tsx` stays, unregistered, to keep upstream merges small.
