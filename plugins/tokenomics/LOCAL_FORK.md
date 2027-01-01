# Plugin provenance

Maintained repository: https://github.com/avm-bb/makosh-tokenomics

Branch: `main`

Marketplace: [avm-bb/bb-marketplace](https://github.com/avm-bb/bb-marketplace/tree/main/plugins/tokenomics)

Upstream: https://github.com/danielbachhuber/bb-plugins

Upstream directory: `bb-plugin-tokenomics`

Base revision: [ca8bc0660b8bd06e68dc3a81eb2f9f1b78b95fb4](https://github.com/danielbachhuber/bb-plugins/tree/ca8bc0660b8bd06e68dc3a81eb2f9f1b78b95fb4/bb-plugin-tokenomics)

## Review upstream changes

Run the first command once in a fresh clone. Existing clones can check the URL with `git remote get-url upstream`.

```sh
git remote add upstream https://github.com/danielbachhuber/bb-plugins.git
git fetch --no-tags upstream main
split=$(git subtree split --prefix=bb-plugin-tokenomics upstream/main)
git log --oneline HEAD.."$split"
git diff HEAD..."$split"
```

Review the split history before integrating it on a topic branch. Keep local changes and test the package before updating the marketplace.

## Import history

Imported into `bb-marketplace/plugins/tokenomics` with git subtree. The upstream authors, licenses and notices are retained.
