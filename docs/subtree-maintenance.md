# Maintaining the BB marketplace

[avm-bb/bb-marketplace](https://github.com/avm-bb/bb-marketplace) publishes `marketplace.json` on `main` under the BB marketplace ID `mesteriis`. All entries install from their own directories in this repository. A normal Git clone includes the complete source of each plugin.

## Clone and attach remotes

```sh
git clone https://github.com/avm-bb/bb-marketplace.git
cd bb-marketplace
node scripts/configure-subtree-remotes.mjs
```

For an existing marketplace clone, inspect `git remote -v` first. If `origin` still identifies the old marketplace, run `git remote set-url origin https://github.com/avm-bb/bb-marketplace.git`. The setup script validates the registry, checks all known URLs and adds missing remotes. If a URL differs, compare it with [subtrees.json](../subtrees.json) before changing any local configuration.

## Read the source registry

For each imported package, `prefix` is its path here, `upstream` is the author’s repository and `upstreamSubdir` locates the original sources. `upstreamRevision` identifies the base used for upstream comparisons. The registry key and the installed BB ID can differ. For example, `plugins/treadchat` installs as `makosh-treadchat`.

| Maintenance | Source of local changes | How to compare updates |
| --- | --- | --- |
| `standalone` | A single-plugin repository in `avm-bb` on `main` | Split only the recorded directory of the author’s collection. |
| `fork` | The `marketplace/<key>` branch of an existing GitHub fork | Compare with the original plugin repository. The default branch may still follow the author. |
| `aggregate` | This repository only | Compare the local folder with the author’s repository. There is no separate fork to push to. |

Agent instructions, Open in Window, Secrets (`scott-secrets`) and Source Control retain their authors’ display names. Their `avm-bb/bb-plugin-<id>` repositories package the original runtime code for standalone builds. Keep the display names and repository URLs in sync with `scripts/check-subtrees.mjs`.

Every entry has an `upstream-<key>` remote. Separate repositories also have a `plugin-<key>` remote. For them, `commit` records a revision on the maintained branch. Marketplace-only edits can exist on top of that revision. For an `aggregate` entry, `commit` retains the historical import revision. Read the corresponding `LOCAL_FORK.md` before reconciling changes.

## Review and integrate upstream changes

Use a clean topic branch. For example, in a fresh clone of the standalone [Makosh Agent Plugins](https://github.com/avm-bb/makosh-agent-plugins) repository, run the following commands.

```sh
git remote add upstream https://github.com/patleeman/bb-plugins.git
git fetch --no-tags upstream main
split=$(git subtree split --prefix=packages/bb-plugin-agent-plugins upstream/main)
git log --oneline HEAD.."$split"
git diff HEAD..."$split"
```

Check an existing `upstream` with `git remote get-url upstream` before adding it. Merge the reviewed split history into the maintained branch through a topic branch. For a single-package upstream, compare its branch directly. Preserve local changes, author credits and licenses. Run package checks and the build before publishing.

In the marketplace, fetch the maintained branch and compare trees before integration. For example, to review Makosh Meetings from the root of the marketplace, run the following commands.

```sh
git fetch --no-tags plugin-meetings marketplace/meetings
git diff --stat HEAD:plugins/meetings FETCH_HEAD
```

For a subtree with a matching import history, `git subtree pull --prefix=plugins/meetings plugin-meetings marketplace/meetings --squash` integrates the reviewed branch. If history differs, reconcile the package changes on the topic branch and review the result. For a marketplace-only package, compare its prefix against the fetched upstream tree and apply the relevant changes there. Never import an entire upstream collection into a plugin directory.

## Before publishing

Keep the package name and catalog ID stable. Set the BB display name in `bb.name` and `displayName`. Update the registry revisions, source notes and READMEs. Run the package’s checks and build, regenerate the site catalog, then validate the integration.

```sh
node site/scripts/catalog.mjs
node scripts/check-manifests.mjs
node scripts/check-subtrees.mjs
node --test scripts/*.test.mjs site/test/*.test.mjs
```

Inspect `git diff --cached` and scan for secrets. Exclude runtime data, dependency directories, browser profiles and machine-specific settings. Updating Git remotes does not change installed BB plugins.

## GitHub Actions

`CI` validates all collection manifests and subtree provenance on each PR and push. It runs repository tests and checks the plugin directories changed by that event. Changes to `.github/workflows/ci.yml` also run Source Control to verify that its CSS tests can build the plugin with the pinned BB CLI. Catalog metadata alone triggers only the repository checks. The stable `CI result` job fails when an applicable check fails. Package jobs may be skipped only when catalog validation succeeded.

Package jobs require their own npm lockfile, run the package's `check` script (or its available typecheck/test scripts), and use its own build recipe with pinned BB 0.52.1. Jobs have time limits and concurrency is capped at four. All workflows use read-only repository access except the tag release job. They never run privileged `pull_request_target` code.

For an explicit full compatibility audit, dispatch `CI` with `full_audit=true`. This includes imported packages with unresolved upstream/platform requirements and can fail; those failures must be fixed in the appropriate maintained source, not suppressed. Packages without tests do not gain test coverage merely by passing a build. Dependabot continues to propose Mail runtime/tooling updates and Actions updates, with a three-PR limit for Mail and no automatic TypeScript major proposals. Dependency PRs are reviewed and are not automatically merged.

## Instruction ownership

Agent instructions is the active instruction manager. Existing global and project instruction files remain authoritative in their scopes. Rules migrated from other instruction plugins are stored privately in BB, not in this public repository. Project Instructions has been removed; the bundled Custom Instructions plugin is disabled.
