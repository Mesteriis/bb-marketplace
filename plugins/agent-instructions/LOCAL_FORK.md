# Plugin provenance

Maintained repository: https://github.com/avm-bb/bb-plugin-agent-instructions

Branch: `main`

Marketplace: [avm-bb/bb-marketplace](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/agent-instructions)

Upstream: https://github.com/smsunarto/bb-plugins

Upstream directory: `plugins/agent-instructions`

Base revision: [3adfcdac51744af4b4ba519ee616adf76aed2e66](https://github.com/smsunarto/bb-plugins/tree/3adfcdac51744af4b4ba519ee616adf76aed2e66/plugins/agent-instructions)

## Review upstream changes

Run the first command once in a fresh clone. Existing clones can check the URL with `git remote get-url upstream`.

```sh
git remote add upstream https://github.com/smsunarto/bb-plugins.git
git fetch --no-tags upstream main
split=$(git subtree split --prefix=plugins/agent-instructions upstream/main)
git log --oneline HEAD.."$split"
git diff HEAD..."$split"
```

Review the split history before integrating it on a topic branch. Keep local changes and test the package before updating the marketplace.

## Import history

Imported into `bb-marketplace/plugins/agent-instructions` with git subtree. The upstream authors, licenses and notices are retained.
