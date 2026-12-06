## Git in BB

Git opens on what needs you, as a list or board, by category. Projects is one table of attached copies with views, fetch and pull; an optional server check warns of new commits on the server. Attach copies from sources or a trusted path. Stage files or hunks, commit (checked for secrets, hidden text direction) or amend, stash, tag, pick, revert, reset, undo from the reflog, pull by merge or rebase, carry changes over a switch, push after a dialog, tidy branches. Merge or rebase after a conflict preview; resolve in editor. Your setup (hash-gated) prepares worktrees, not agents.

## Forge and account detection

Each copy is matched to its forge from its `origin` remote (SSH aliases through `ssh -G`). Others by their version endpoint, anonymously. The account is chosen by owner, organization or server; if two fit equally, it asks.

## Projects folder and catalog

The **Projects folder** setting (default `~/projects`) and its exclusions define the projects: a folder with `.git`; worktrees and submodules belong to their parent; hidden and dependency folders are skipped. **Catalog** lists them in two tables with branch and state beside every account's repositories, marks what is cloned, clones into a category, fetches or pulls chosen projects by each origin's account, and makes a **New project** from a GitHub or local template, with its repository.

## History

History (also in a thread's **Git** tab) draws the commit graph of all refs or HEAD, uncommitted changes on top, a commit's facts, files and diff, a file's history (renames followed) and blame.

## Line review

**Review** (also in a thread's **Git** tab) shows a copy's diff. Comment on lines, files or the whole diff, suggest and apply changes, and send threads to its agent, which answers with `bb git-dashboard review`. AI runs review, summarize, explain or fix in own threads; @reviewer asks the reviewer. It follows the copy, keeps drafts, marks Viewed, reverts and finds. Files with hidden direction characters or weakened tests are labelled; agents get `risks`.

## My PRs

**My PRs** lists the pull requests of every connected GitHub, GitLab, Gitea and Azure DevOps account by tab and repository, with blocker chips as filters. Search, fold, hide repos. Alerts on failing CI, comments, review requests, assignments, merges.

## Pull requests and issues

A pull request opens with discussion (Markdown), Jira links, checks, files (split, highlighted) with line threads, commits. Comment, reply, resolve, delete your comments, review, request reviewers, edit, close, update the branch, merge now or when checks pass (deleting the branch): each confirmed, where the forge allows. Link it to a thread, ask, explain; Fix with agent hands a thread or failed check to an agent, whose answers wait as drafts. github.com PR links open here. Issues open, close, reopen, create. An agent can watch a PR; its thread wakes once on a failed or finished check, comment, conflict or merge.

## CI/CD

A copy's and a thread's **CI/CD** tab list GitHub Actions, Gitea Actions, GitLab CI/CD or Azure Pipelines runs with filters; a run opens at its failed job's error line; re-run, cancel or run a workflow once confirmed. **Templates** write a pipeline for the copy's stack to a new branch and pull request. **CI/CD** in Git sums up every linked repository. Ask agent and `bb git-dashboard ci` give agents runs as untrusted text.

## Accounts

Connect GitHub, GitLab, Azure Repos or Gitea; **Check** shows what a token can do. Repository tabs show Code, CI/CD, issues, variables where supported; secret values stay in the provider. Clone, fetch, push and new PRs (prefilled; draft, reviewers) use the account after preview. HTTPS Git uses the account’s macOS Keychain entry (New project adds it). API tokens go to Makosh Credential Vault when enabled, else BB’s secret settings.

A thread's **Git** tab sums up its copy: changes, pull request, CI, review, history. Pin a copy or PR; grant agents read or write.
