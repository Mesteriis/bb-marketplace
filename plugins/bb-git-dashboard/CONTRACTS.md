# BB contracts used by BB Git Dashboard

The target installation is BB 0.50.1, Plugin SDK 0.6.157, Git 2.55.0. The matching upstream BB tag is `desktop-v0.50.1` at `a08e116566d1785bc04578a866df8a0359157dd4`. The module paths below are relative to that BB revision. The public package's bundled declarations, rather than private imports, define the build contract.

| Surface | SDK symbol and status | Evidence |
| --- | --- | --- |
| Standalone navigation | `packages/plugin-sdk/src/app-contract.ts`, `PluginSlots.navPanel`, public | Clean BB Web opened `/plugins/bb-git-dashboard/git` without a thread. |
| Thread panel and pinned views | Same source, `PluginSlots.experimental_tab`, `ExperimentalPanelController.openTab`, experimental | Pinned worktree opened in browser QA. PR pinning and context-bound thread controls compile. |
| Agent tools and approvals | `packages/plugin-sdk/src/backend-contract.ts`, `PluginAgents.registerTool`, `PluginUi.requestInput`, public; `PluginSlots.pendingInteraction` in app contract | Tool and interaction registrations load. The clean profile's unsigned Codex provider returned HTTP 401 before agent execution. |
| Selected host | `packages/plugin-sdk/src/host-contract.ts`, `experimental_defineHostEntry`; backend `PluginHosts.experimental_client`; transport `apps/server/src/services/plugins/plugin-host-rpc.ts`, experimental | Separate host bundle built; live BB routed attach, diff, stage, commit, fetch and push to the test daemon on the selected host. No alternate host is chosen for errors. |
| Existing worktree | `packages/sdk/src/areas/threads.ts`, `ThreadsArea.spawn`; SDK `CreateThreadRequest.environment` with `workspace.type: unmanaged`, public | CLI in clean profile resolved an existing linked worktree to its canonical path and preserved the marker through thread archive, thread delete and environment delete. Agent file read requires a signed-in test provider. |
| Secrets | `packages/plugin-sdk/src/backend-contract.ts`, `PluginSettings.define` with `secret: true`, public | Live settings schema loads. Tests cover API credential selection and sanitization against an HTTP double. Git credentials are resolved independently by Git on macOS; a real Keychain and provider-identity scenario remains unverified. |
| State and reload | Same backend source, `PluginStorage.kv`, `PluginRealtime.publish`, public; app SDK `useRealtime` | Local and publication journal state is persisted. Stopped in-flight requests surface a durable unknown outcome, and process-local previews expire on reload. A cold-reload browser scenario with a pending provider write remains unverified. |

The compact views use BB's own tab registry. Registering this plugin in a Chertog tile would require a supported integration beyond these slots. The standalone dashboard and thread tab use only BB itself.

Provider references: [GitHub REST pull requests](https://docs.github.com/en/rest/pulls/pulls), [GitHub review requests](https://docs.github.com/en/rest/pulls/review-requests), [Azure Git REST 7.1](https://learn.microsoft.com/en-us/rest/api/azure/devops/git/), [Gitea 1.24 API](https://docs.gitea.com/api/1.24/). Local commands were exercised against system Git. Contents from all providers and local repositories are treated as data.

GenUI may call threadChanges with the reply thread ID and a branch,
uncommitted or commit target. The server accepts only the host-authenticated
genui plugin caller and resolves the working directory and host through BB.
The operation reads the same diff as Review and never attaches a copy.

## Local actions (0.19)

`git` (RPC and host) takes the actions of `src/core/git.ts`. The reads are in `reads`; every other action is a write that goes through the operation journal, and an agent runs only `agentAllows` of `src/core/agent-policy.ts`: reads, `hunk`, `stage` and its own `commit` (no author, no `amend`).

- Stash: `stashList`, `stashShow` (reads); `stashSave`, `stashApply`, `stashPop`, `stashDrop`. An entry is the hash of its commit.
- `cherryPick`, `revert`: `commit`, `expected` (the head seen), `noCommit`, `mainline` (merge commits only).
- `commit` with `amend`: the answer's `amended` carries the replaced commit and whether it was in the upstream. `push` with `lease`: the hash the remote branch must be at; the account push (`remoteAction` push) carries it too.
- `branchRename`, `branchDelete` (`force` is `-D`), `branchCleanup` (read), `branchCleanupDelete`: each branch with the tip seen. Remote branches are not touched.

## Commit check (0.20)

- `commitCheck` (read, `amend?`) answers `check: {findings, hash}`. A finding is `{kind: "secret", rule, path, line?}`, `{kind: "large-file", rule, path, size}` or `{kind: "protected-branch", rule, branch}`; it never holds a value. `hash` is the SHA-256 of the findings, the tree to be committed and the amend flag.
- `commit` takes `acknowledged` (that hash). Without findings it is ignored; with findings a commit without the matching hash is refused with `COMMIT_CHECK` (the `detail` lists the findings without values), and a hash of an index that changed is refused the same way. The check runs inside `localGit` around `commit`.
- `agentAllows` refuses a `commit` that carries `acknowledged`, like `author` and `amend`; `commitCheck` is a read.
- `LARGE_FILE_BYTES` (`src/core/commit-check.ts`) is 5 MiB: a file added or changed above it is a finding. `protectedBranchNames` (`src/core/merge/branches.ts`) is `main`, `master`, `develop`, `trunk`, shared with the branch cleanup.
- `{kind: "unscanned", rule: "too-many-files", count}` and `{kind: "unscanned", rule: "diff-truncated", path}` say that part of the change was not scanned (files past 2000, a file's diff cut at 1 MiB, in the per-file mode used when the whole diff is over 8 MiB or not UTF-8). They are findings like the others: in `hash`, confirmed by `acknowledged`, refused for an agent.
- `commitCheck` creates objects (`write-tree`, `mktree`) in `.git/objects`, without changing refs or the index.
- Assignments are looked for in the first 4096 characters of a line; tokens of known formats in the whole line, up to `MAX_SCANNED_LINE` (1,000,000 characters): a longer line is `unscanned` (`line-too-long`, with `line`). `unscanned` rules: `too-many-files`, `diff-truncated`, `not-utf8`, `line-too-long`.
- `check.findings` shows at most `MAX_SHOWN_FINDINGS` (200) and `omitted` counts the rest; `hash` is over all findings.

## Pull request creation (0.21)

- `pullDefaults` (read; `forge`, `base` as a branch name) answers `defaults: {title, body, template, otherTemplates, closes, closing, closingReason, basis}`. It is local: commits are counted above `origin/<base>` (else the local `<base>`; `basis.base` is null when neither exists, then no commit is counted), the template is read with `git ls-tree` and `git show` at that base (else at HEAD), never from the forge. `agentAllows` lets an agent run it (it is in `reads`).
- Title: the subject of the one commit above the base, else the branch name without `feature/`, `fix/`, `bugfix/`, `hotfix/`, `chore/`, a `-thr_…` or hash suffix and a leading issue number, `-`/`_` as spaces, capitalised, at most 220 characters. Description: the template if there is one (at most 64 KiB), else the commit subjects (30 at most, then `…and N more`) with bodies of at most 600 characters; at most 8000 characters, cut with `…(truncated)`. Issue numbers come from the branch (`123-…`, `issue-123`, `gh-123`) and commit messages (`close[sd]`, `fix(es|ed)`, `resolve[sd]` + `#n`); a `Closes #n` line is added unless the text already has one. Azure DevOps gets no closing lines: `AB#n` links work items, not issues.
- Template places, fixed, case as written: GitHub `.github/pull_request_template.md`, `pull_request_template.md`, `docs/pull_request_template.md`, then `.github/PULL_REQUEST_TEMPLATE/*.md`; GitLab `.gitlab/merge_request_templates/Default.md`, else the first `*.md` of that directory by name; Gitea `.gitea/pull_request_template.md` and the GitHub places; Azure `.azuredevops/…`, `.vsts/…`, `docs/…`, `pull_request_template.md` (all `pull_request_template.md`). The first found is used; the others are listed in `otherTemplates`.
- `pullMutation` `create` takes `draft?` (false when absent) and `reviewers?` (up to 10 names, the `review` name rule). Draft at creation: GitHub sends `draft: true`; Azure DevOps sends `isDraft: true` (the creation body is the pull request object, whose `isDraft` is documented; creating works, while the update API still cannot change the draft state of an existing pull request, see `pullLimitation("azure", "draft")`); Gitea and GitLab have no draft field at creation, so a draft is the `WIP: ` / `Draft: ` title prefix, the same mark their review writes use. `createLimitation(forge, option)` (`src/core/pulls/capabilities.ts`) is null for every forge today; a forge that cannot would be refused in the UI with that text and in `prepare` with `PROVIDER_UNSUPPORTED`.
- Reviewers are requested after the pull request exists, one `review` mutation each (`expected` is the created head). Azure takes reviewer identifiers (GUIDs): other names are refused at `prepare` with `INVALID_INPUT`, before anything is created. A request that fails does not undo the pull request: the outcome is `status: "completed"`, `pullNumber`, `code: "OUTCOME_PARTIAL"` and `reviewers: {added, failed: [{name, code}]}`, with a `Reviewer not added · name · CODE` summary line, in the answer and in the operation journal. GitLab Free keeps one reviewer: the rest are `PROVIDER_UNSUPPORTED`.
- The preview lines carry `Draft · yes` and `Reviewers · a, b` when chosen. A preview is spent by its first `publish`: a second one is `PREVIEW_EXPIRED`, creates no pull request and requests no reviewer.
- `git_dashboard_publish` accepts `draft` for an agent and refuses `reviewers` with `ACCESS_DENIED` before anything is prepared (`agentPullAllows`).
- Not verified against live servers: the forge behaviours above rest on their API documentation (Azure's create-body `isDraft` is shown by the pull request object, the create page's body table was not checked field by field) and on tests with a stand-in HTTP layer.
