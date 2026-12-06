## Git in BB

Git opens on an overview of what needs you, as a list or board, by category. Projects is one table of attached copies with views, fetch and pull. Attach copies from sources, environments or a trusted path. Stage files or hunks, commit (checked for secrets and hidden text direction) or amend, stash, pick, revert, push after a dialog, tidy branches. Merge or rebase after a conflict preview; resolve in an editor.

## Forge and account detection

Each copy is matched to its forge from its `origin` remote (SSH aliases through `ssh -G`). Other servers are recognised by their public version endpoint, asked anonymously from the copy's host. The account is chosen by owner, organization or server; when two fit equally, it asks.

## Projects folder and catalog

The **Projects folder** setting (default `~/projects`) and its exclusions define the projects: a folder with `.git`; worktrees and submodules belong to their parent; hidden and dependency folders are skipped. **Catalog** lists them in two tables with branch and state beside every account's repositories, marks what is cloned, clones into a category, fetches or pulls chosen projects, and makes a **New project** from a GitHub or local template, with its repository.

## History

A working copy's History tab, also in a thread's **Git** tab, draws the commit graph of all refs or HEAD with uncommitted changes on top, and a commit's facts, files and diff.

## Line review

**Review**, in Git or a thread's **Git** tab, shows a copy's diff. Comment on lines, files or the whole diff, suggest and apply changes, and send threads to the copy's agent, which answers each with `bb git-dashboard review`. AI runs review, summarize, explain or fix in their own threads; @reviewer asks the reviewer. It follows the copy, keeps drafts, marks Viewed, reverts and finds. Files with hidden direction characters or weakened tests are labelled; agents get `risks`.

## My PRs

**My PRs** lists the pull requests of every connected GitHub, GitLab, Gitea and Azure DevOps account by tab and repository, with states in words and chips that count and filter what blocks them. Search, fold or hide repositories. Alerts on failing CI and new comments.

## Pull requests and issues

A pull request opens with its Markdown discussion and Jira links, checks, files (side by side, highlighted) with line threads, commits. Comment, reply, resolve, delete your comments, review, request reviewers, edit, close, update the branch, merge now or when checks pass (and delete the branch): each confirmed first, where the forge allows. Link it to a thread, ask or explain it; Fix with agent hands a thread or failed check to an agent, whose answers wait as drafts. github.com PR links open here. Issues open, close, reopen, create. An agent can watch a PR; its thread is woken once by a failed or finished check, a comment, a conflict or a merge.

## CI/CD

A copy's and a thread's **CI/CD** tab list GitHub Actions, Gitea Actions, GitLab CI/CD or Azure Pipelines runs with filters; a run opens as a page at its failed job's error line, to re-run, cancel or run a workflow after confirmation. **Templates** write a pipeline for the copy's stack to a new branch with a pull request. **CI/CD** in Git sums up every linked repository. Ask agent and `bb git-dashboard ci` pass runs to agents as untrusted text.

## Accounts

Connect GitHub, GitLab, Azure Repos or Gitea in three steps; **Check** shows what a token can do. Repository tabs show Code, CI/CD, issues and variables where supported. Secret and variable values stay in the provider. Clone, fetch, push and new PRs (prefilled from the branch; draft, reviewers) go through the account after a preview. HTTPS Git uses the account’s macOS Keychain entry, which New project adds. API tokens go to Makosh Credential Vault when enabled, else BB’s secret settings.

A thread's **Git** tab sums up its copy: changes, pull request, CI, review, history. Pin a copy or PR; grant agents read or write.
