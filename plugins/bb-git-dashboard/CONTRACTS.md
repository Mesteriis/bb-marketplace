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
