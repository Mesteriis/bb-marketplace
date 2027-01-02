# Plugin provenance

Maintained repository: https://github.com/avm-bb/bb-plugin-scott-secrets

Branch: `main`

Marketplace: [avm-bb/bb-marketplace](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/scott-secrets)

Upstream: https://github.com/smsunarto/bb-plugins

Upstream directory: `plugins/scott-secrets`

Base revision: [4936b0323c4b3901d8ff3316618bb28622c2c439](https://github.com/smsunarto/bb-plugins/tree/4936b0323c4b3901d8ff3316618bb28622c2c439/plugins/scott-secrets)

## Review upstream changes

Run the first command once in a fresh clone. Existing clones can check the URL with `git remote get-url upstream`.

```sh
git remote add upstream https://github.com/smsunarto/bb-plugins.git
git fetch --no-tags upstream main
split=$(git subtree split --prefix=plugins/scott-secrets upstream/main)
git log --oneline HEAD.."$split"
git diff HEAD..."$split"
```

Review the split history before integrating it on a topic branch. Keep local changes and test the package before updating the marketplace.

## Import history

Imported into `bb-marketplace/plugins/scott-secrets` with git subtree. The upstream authors, licenses and notices are retained.
