# Plugin provenance

Maintained repository: https://github.com/avm-bb/makosh-read-aloud-local

Branch: `main`

Marketplace: [avm-bb/bb-marketplace](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/read-aloud-local)

Upstream: https://github.com/csells/bb-plugins

Upstream directory: `plugins/read-aloud`

Base revision: [908e99bb89b28ddd075797fdf2ec73a8204ff3a1](https://github.com/csells/bb-plugins/tree/908e99bb89b28ddd075797fdf2ec73a8204ff3a1/plugins/read-aloud)

## Review upstream changes

Run the first command once in a fresh clone. Existing clones can check the URL with `git remote get-url upstream`.

```sh
git remote add upstream https://github.com/csells/bb-plugins.git
git fetch --no-tags upstream main
split=$(git subtree split --prefix=plugins/read-aloud upstream/main)
git log --oneline HEAD.."$split"
git diff HEAD..."$split"
```

Review the split history before integrating it on a topic branch. Keep local changes and test the package before updating the marketplace.

## Import history

Imported into `bb-marketplace/plugins/read-aloud-local` with git subtree. The upstream authors, licenses and notices are retained.

## Local integration

Retains the local macOS Milena voice and HTTP route. Ports the verified audio chunks and retry changes from upstream 0.1.6. The Edge v2 authentication change is excluded.
