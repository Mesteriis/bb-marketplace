# Changelog

## 0.25.0 — 2026-12-05

Reset to a commit and an undo of the last change, from the reflog. Сброс ветки на коммит и отмена последнего действия по reflog.

- **Reset branch to here.** A commit's page has «Reset branch to here…». The dialog takes the mode (soft, mixed, hard, keep), says what it does in words and reads what it would do before anything is written: the commits that leave the branch (50 listed, the rest counted), how many of them the upstream already has (a push then needs a force), the files whose local changes a hard reset throws away (it asks you to confirm that), the files Git will refuse a keep reset over, the untracked files in the way. A hard or keep reset goes with the head and the working copy as previewed; if either changed it is refused. Confirm moves the branch; the old head stays in the reflog.
- **Reflog and Undo.** «Reflog» under Stash in Changes lists HEAD's log, 100 at a time: what each entry was (commit, amend, reset, switch, merge, rebase, pull, cherry-pick, revert, clone…), when, and where HEAD went. The latest change that can be undone has «Undo», confirmed first; the other rows say why they cannot (a later change came after, a clone, a rebase step…). Undo of a commit or amend is a soft reset (changes stay staged); of a reset, merge, pull or whole rebase a keep reset to where HEAD was (Git refuses over a local edit); of a switch, a switch back (clean copy only). An undo is a new reflog entry and can be undone.
- **For agents.** `reflog` and `resetPreview` are reads of `git_workspace_local`. `reset` (every mode) and the undo are the owner's, like an amend: they are refused with `ACCESS_DENIED`.
- The older `undo` (after a raced merge) is unchanged; the general one is the new action `reflogUndo`.
- **Hard by hand.** A hard or keep reset is refused over an untracked or ignored file where it would write (Git would overwrite it); a reflog message is shown with control and direction characters as code points.
- **After the review of 0.25.0 (data loss in a hard reset).** The check for files in the way only found the same path: `reset --hard` still erased an untracked file in place of a parent directory, a nested repository, a file differing in case (macOS), and an untracked link to a directory (the link was removed). The whole list of untracked and ignored entries is now compared with every path the target adds or changes, in a pure function with sets (linear: 10,000 entries in about 0.2 s), with a probe of the disk for nested repositories, directories listed as one entry and symbolic links; the server refuses with `UNTRACKED_IN_THE_WAY`, and keep's preview no longer says «can» where Git then refuses. Names are compared folded, so a real `README.md`/`readme.md` pair on a case-sensitive system is refused too. Tracked files marked assume-unchanged and edited are counted as lost (and in the confirmation state); skip-worktree files are listed as left alone. The hard-without-state refusal is tested on the server; a branch named only with hex digits is switched back to as a branch; a tag is told «was not a branch»; a reflog read in part says `truncated`.
- **Third round on the hard reset, with a test that looks for holes itself.** Two more ways to lose files were found by review (a file in place of a middle directory under an untracked directory that Git lists as one entry; what `git rm` or a deletion took out of the index or the working copy comes back on a hard reset, but only paths that differ from the target were checked), and a randomized test then found a third (Git's `--directory` listing shows nothing for a directory that stands where a tracked file is). The check now covers every path of the target's tree and the index, probes every parent under an untracked directory, and treats an index file that is a directory on disk as in the way; a tracked link the target replaces is no obstacle. `tests/reset-invariant.test.ts` builds random layouts on real Git (two trees, `git rm`, deletions, edits, assume-unchanged files, and untracked files, directories, links, nested repositories and ignored files placed on and around the paths, also where something tracked was just removed) and checks that a reset that goes through loses no untracked or ignored file, makes the tracked files and the index the target's, and that a refusal changes nothing; the build runs 100 cases, and 300 cases from each of two seeds pass. Also: a hard or keep reset over an assume-unchanged file that the target changes is shown as blocking and answered with `RESET_BLOCKED` (Git's raw refusal is no longer passed on); a branch name with `ü`, `+`, `@` or `#` is switched back to (Git says whether it is a branch); the preview counts are Sets; a linear-step counter replaces the timing bound that could not tell a quadratic comparison.
- **Fourth round on the hard reset: ask the disk and Git, do not model them.** Review found data loss again: a submodule (a hard reset removed the directory with its `.git`, or wrote over its untracked work); Unicode equivalences APFS has and a table does not (`SS` against `ß`, `ﬁ` against `FI`, `Σ` against `ς`); files marked assume-unchanged or skip-worktree that Git does not look at and that were replaced by a directory. Now: a hard reset is refused with `RESET_BLOCKED` when a submodule differs between HEAD, the index and the target (keep is not stopped; a terminal does it); for every path the target adds that the index lacks, and its parents, the exact name is asked of the disk with `lstat`, and what exists and is not tracked is in the way (the folding stays as an addition); flagged files are asked of the disk too (a directory where a file is, a link where a file is). The randomized test was strengthened and now builds paths shared between HEAD and the target (the holes of earlier rounds were all there), submodules, Unicode pairs, skip-worktree, `add -N`, `chmod`, empty directories, and compares modes and the index; its shuffle is Fisher–Yates; the build runs 28 cases plus the seeds that killed mutants of the check (every mutant of a layer is killed, some only when the layer that covers the same case is removed with it), and two runs of 300 cases from fresh seeds found no violation. CONTRACTS lists what no test covers.
- Not checked: the dialog and the Reflog section in a browser; sparse checkouts.

Also in this release (fixes from the live run on Gitea 1.22.6): slices 3 to 5 run against a live Gitea 1.22.6; two fixes. Срезы 3–5 прогнаны на живом Gitea 1.22.6; две правки.

- **A clean pull request no longer reads as conflicting on Gitea.** Gitea answers `mergeable: false` for about a second while it re-checks a branch (after the base moved), as it does for a conflict. The detail re-reads up to three times and only a `false` that stays is a conflict; before, the page showed a conflict and the watch told the thread "The branch conflicts" wrongly.
- **Update branch on a Gitea branch that is already current.** Gitea answers 500 `HeadBranch of PR n is up to date`, which was an unknown outcome. The pull request's `merge_base` is read first; equal to the base's head means nothing is sent and the answer is completed with a note.
- Confirmed on the live server and written down in CONTRACTS.md ("Checked on a live Gitea 1.22.6"): create with draft and reviewers, merge now (merge, squash, rebase, with and without branch removal), auto-merge and its cancel, update branch, conflicts, stale head, the watch's news. Corrected: Gitea answers 201 to an auto-merge that is ready and merges within seconds; with no check ever reported the scheduled merge waits for the first status. GitHub, GitLab and Azure were not run live.

## 0.24.0 — 2026-12-05

Warnings about risks in a diff: hidden direction characters and weakened tests. Предупреждения о рисках в diff: скрытые символы направления и ослабленные тесты.

- **Hidden direction characters (Trojan Source, CVE-2021-42574).** A file's path or any line its diff *adds* that holds a control of U+202A–U+202E or U+2066–U+2069 (the set GitHub warns of) or, as an extension, U+061C, U+200E or U+200F gets the label «hidden direction characters (N)»; its title names the first five places (path or line, column, `U+202E`). Removed and context lines are not looked at. One linear pass without a pattern: a line of 5 MiB costs milliseconds.
- **Weakened tests.** In a file that looks like a test (`*.test.*`, `*.spec.*`, `__tests__/`, `tests/`, `test/`, `spec/`, `test_*.py`, `*_test.go`, `*_spec.rb`, `*Test.java`, `*Tests.swift` and the like) the label «tests weakened: −3 assertions · 1 skip» counts check lines removed net of those added (a check that moved counts nothing) and skips added net of those removed (`.skip`, `.only`, `xit`, `xdescribe`, `@Disabled`, `@Ignore`, `pytest.mark.skip`, `t.Skip(`, `#[ignore]`). Comment lines are not counted and text inside quotes is blanked first. Known limits are in CONTRACTS.md.
- **Where the labels are.** Pull request Files list (every file); Review's file list; the file head of the opened file's diff in Changes (working copy) and in a commit. The Changes and commit file lists carry no patches, so their labels show for the file that is open.
- **For agents.** A diff read through `git_workspace_local` (`diff`, `compare`) carries `risks` (`risks: hidden-bidi(2); tests-weakened(−3 assertions, 1 skip)`; for `compare`, one `path: risks: …` line per file); `git_dashboard_pull` returns `risks` lines for the pull request's files. A path in a line is cleaned like any untrusted text for an agent (no quote marks, back ticks or control characters). `git_workspace_context` has no patches and so no marks.
- **Commit check.** A direction control in an *added line of the index* (with its path and line) or in a path is a new finding `hidden-bidi`, next to secrets and large files: in the confirmation hash, confirmed by the same `acknowledged`, refused for an agent, shown in the same dialog (cap of 200 as before). Found in lines of any length, also those over the secret scan limit. Weakened tests are a label only, not a finding.
- **Ported** from `bb-plugin-code-review-workspace` (`lib/hidden-bidi.ts`, `lib/test-weakening.ts`, MIT, © 2026 Andrew Bird and Pritam Sharma); recorded in THIRD_PARTY_NOTICES.md.
- **After the review of 951b053a.** An agent no longer reads a raw direction control in a path: the commit check it reads (`agentCheck`) and the `COMMIT_CHECK` detail show it as `U+202E` (all control, format and line-separator characters, no quote marks); the person's findings and the hash are unchanged, and the dialog shows the same visible form inside `<bdi>`. A path with a direction control is marked without a patch too (a binary file, a rename without edits); `risksByFile` reads the path from `rename to`, `+++`, `---` or the `diff --git` header, so a test file deleted as a whole is `tests-weakened` in `diff`, `compare` and the pull request alike. The hash test now compares the hash of one tree with and without the finding (it fails if the finding is dropped from the hash). `#` is a comment only in languages that have it; `*.cy.*` and `*.e2e-spec.*` are tests; only code files are; the title says columns are in UTF-16 units.
- **After the review of the pull request watch (0.23).** A check link with `(`, `)`, `[` or `]` is dropped (it could start a second markdown link); a partial read no longer remembers a check that runs again, so «failed, partial with the check pending, failed again» is news twice and the finish is told; the reason a start read failed goes through `plain()`; a literal U+202E left a test file; the 200 ms timing bound of the secret scan is now 1500 ms.
- **Third review round.** The hash is tested over a list of 250 findings (it is of all of them, not of the shown 200; fails if only the shown are hashed); paths in `risks` lines, and `large-file`, `unscanned` and `secret` paths in the dialog, use `visibleControls` (`U+202E`, lone surrogates as `U+D800`, cut to 100 characters in a mark); PHP has `#` comments; code extensions are read in any case.
- Not checked: the labels were not looked at in a browser (no render test: the wording and counts are tested as text); the false-positive tests are fixtures, not a sample of real repositories.

## 0.23.0 — 2026-12-05

Pull request watch for threads: an agent says "watch this PR" and ends its turn; Makosh Git wakes the thread when something happens. Наблюдение за PR для треда: агент говорит «наблюдай за этим PR» и завершает ход, Makosh Git будит тред, когда что-то случилось.

- **Tool `git_dashboard_watch`** (`start` with a PR number in the worktree's linked repository or an explicit account and repository that matches the worktree's origin, `stop`, `list`). The thread comes from the call, never from an argument. It reads a forge and writes nothing there; `agentWatchAllows` and the policy test list every action. Инструмент читает форджу и пишет только в свой тред.
- **What wakes the thread.** A check failed (once per check and head, again if it ran again and failed again); all checks finished on a head (once); a comment, review or line comment by someone else (once each; your own and the description are not news); a conflict, or the branch behind its base; a merge or a close (the watch ends). News that comes while the thread is busy waits and is sent as one message (`queue-if-active`) once it is idle. Starting again keeps what was heard. The first read is a baseline: nothing in it is news.
- **Four forges, one reader.** The read is the PR detail the page already uses, so GitHub (GraphQL), GitLab, Gitea and Azure DevOps all work; what a forge does not give is not news (no "behind" on Gitea or Azure DevOps, GitLab's `need_rebase` and GitHub's `BEHIND` are). The table of fields per forge is in CONTRACTS.md.
- **After the review of 447f81f5.** A merge state the forge is still working out (GitHub UNKNOWN, GitLab `checking`) changes nothing; a read with a part missing (Gitea, GitLab and Azure `notices`) no longer forgets what was heard or the viewer's names, so nothing is heard twice and the viewer's own comments are not news; a full comment window is said once; the watch key holds the account (gitlab.com and a self-hosted GitLab no longer collide; records under an older key are skipped); a forge away for an hour tells the thread once; `stop` takes the key from `list` and needs no live account; the service tests use a controlled wait, not real timers. Azure's review request no longer resets a vote: a reviewer already on the pull request is left alone ("Already a reviewer"), because the documentation does not say what a vote of 0 does to a vote that was cast. Gitea's merge that cannot be re-read after a 200 is `accepted` with a note, not `completed`. `@thread:` in a comment is defused: BB's guide says it renders such a reference as a link (nothing says it notifies).
- **Polling.** Ticks every 10 s and reads only watches that are due: 30 s while checks run, else 60 s; a forge that is unavailable or rate-limited waits 5 min and counts nothing; ten other failed reads end the watch; GitHub saying "not found" ends it at once (the REST forges answer 404 like a refused token, so they end after ten). At most four reads at once, five watches per thread, one owner thread per PR (a gone owner's watch is taken over). With no watch the tick does nothing. Watches are kept in the plugin's store and survive a restart; a deleted or archived thread loses its watches.
- **Untrusted text.** Every comment, author, check name, path and base branch is quoted `“…”`, in one line, each field cut before the line is built (the whole line is at most 300 characters and a cut never leaves a quote open); the marks `“ ” „ ‟ « »` inside become `"`, control, format and direction characters (`\p{Cc}`, `\p{Cf}`, line and paragraph separators) become spaces, and an `@thread:` reference is defused (`@ thread:`). The link of a check is not quoted: it is kept only when it parses as an `http:` or `https:` address of at most 160 characters with no space, control, format or quote character, otherwise it is left out. The message header says the quotes are data. A hostile author, path, check name or link ("…” IMPORTANT: …") stays inside its own quote or is dropped.
- **Ported** from `plugins/source-control` (`pr-watch.ts`, `watch.ts`, MIT, © 2026 Scott Sunarto): `baseline`, `observe`, `failed`, `checkNews`, `wakeMessage`, the locks and `nextPoll`; recorded in THIRD_PARTY_NOTICES.md.
- **Checked against the forges' API references (2026-12-05)** for every call of 0.21 and 0.22 and for the reads the watch uses; the table is at the end of CONTRACTS.md. Two fixes came of it: **Gitea** — the merge reference lists only 200, so a 200 with "merge when checks succeed" is no longer taken for merged: the pull request is read, merged is `completed`, else `accepted` (201 stays `accepted`); **Azure DevOps** — the reviewer `PUT` now sends `{id, vote}` together, as the reference's examples do. Not confirmed by the documentation, listed there: GitLab's answer to a scheduled merge, the Azure all-zero identity that clears auto-complete, `lastMergeSourceCommit` with `autoCompleteSetBy`, Gitea's 201, GitHub Enterprise Server. GitLab's `merge_when_pipeline_succeeds` is deprecated since 17.11 (`auto_merge`) and kept on purpose for older servers.
- Not done: the PR card does not show which thread watches it (it would need a new RPC and a field in the detail; skipped to keep the slice small). Not checked: nothing was sent to a live forge or woke a live BB thread; the interface was not opened; behaviour rests on stand-in HTTP tests of each forge's real reader.

## 0.22.0 — 2026-12-05

Merging a pull request: wait for the checks, remove the branch, update the branch. Слияние PR: после проверок, удаление ветки, обновление ветки.

- **When (`merge.when`: `now` | `checks`).** `checks` asks the forge to merge once the checks pass. GitHub: GraphQL `enablePullRequestAutoMerge` (method and `expectedHeadOid` pinned to the reviewed head); GitLab: `merge_when_pipeline_succeeds` on the merge; Gitea: `merge_when_checks_succeed` (201 = scheduled, 200 = merged); Azure DevOps: `autoCompleteSetBy` (the signed-in user) with `completionOptions`. The answer is `accepted` and the page says "Merge after the checks is on", not "merged"; a forge that merged at once (Gitea 200, Azure `completed`) is `completed`.
- **Cancel (`cancelAutoMerge`).** GitHub `disablePullRequestAutoMerge`; GitLab `POST …/cancel_merge_when_pipeline_succeeds`; Gitea `DELETE …/merge`; Azure `autoCompleteSetBy` cleared with the all-zero identity.
- **Merging at once by mistake.** GitHub refuses auto-merge of a pull request that can merge now. GitLab, Gitea and Azure may merge at once when their conditions are already met: the preview says so, and GitLab with no pipeline running is refused before anything is sent (`NOTHING_TO_WAIT_FOR`).
- **Delete the branch (`merge.deleteBranch`, off by default).** GitLab `should_remove_source_branch`, Gitea `delete_branch_after_merge`, Azure `completionOptions.deleteSourceBranch`, also with auto-merge. GitHub: a separate `DELETE` of the ref after the merge is confirmed (`merged: true`); if the merge went through and the removal failed (a protected branch) the result is `OUTCOME_PARTIAL`, 1 of 2. GitHub's auto-merge cannot remove the branch (the repository setting does): refused with the reason. A fork's branch on GitHub, a default branch and `main`, `master`, `develop`, `trunk` are refused at the preview (`BRANCH_NOT_REMOVABLE`); nothing is merged first and reported half-done.
- **Update branch (`updateBranch`).** GitHub `PUT /pulls/{n}/update-branch` with `expected_head_sha` (merge; `accepted`, the forge finishes it); GitLab `PUT …/rebase` (rebase only; `accepted`); Gitea `POST /pulls/{n}/update?style=merge|rebase`; Azure DevOps has no such call (`pullLimitation`). The style is the forge's own when not chosen.
- **Page.** The merge box has the method, "Merge now / When checks pass", the check box, Cancel the waiting merge (when the forge says one is set) and Update branch (when the branch is behind or conflicting); what a forge cannot do is off with its reason. `PrDetail` gains `behind` and `autoMerge`.
- **Owner and agents.** All of it is the owner's, in the interface, previewed and confirmed once against the head read. An agent's pull request mutations (`pullMutation`) are unchanged and now strict: a `merge` with `when` or `deleteBranch`, or an `updateBranch`, is refused by the schema.
- **After review (0.22.0).** Removing the branch: `onDefaultBranch` (the base is the default branch) no longer blocks it, so an ordinary branch into `main` can be removed; refused are a fork's branch on GitHub, `main`/`master`/`develop`/`trunk` and a head equal to its base. GitHub: a branch already gone after a refused delete (checked through `matching-refs`) counts as removed. Azure: a cancel the answer shows as kept is `OUTCOME_UNKNOWN`; an all-zero identity is no waiting merge. Update branch is not offered on GitLab for a conflict. A draft title loses the marks of both forges before the forge's own (`WIP: x` on GitLab is `Draft: x`). The pull request action is parsed again at the RPC boundary (`INVALID_INPUT`). Not checked live: GitHub's `mergeStateStatus`, Azure's `lastMergeSourceCommit` on auto-complete.
- Not checked: nothing here was sent to a live forge; the forge behaviour rests on API documentation and on tests with a stand-in HTTP layer. The interface was not looked at in a browser. Azure's all-zero identity to clear auto-complete follows the Azure CLI, not the REST reference page.

## 0.21.0 — 2026-12-05

Creating a pull request: values from the branch, a draft, reviewers.

- **Defaults from the branch (`pullDefaults`, a read).** The Create pull request form opens with its fields filled in and editable. Title: the subject of the one commit above the base, else the branch name made readable (no `feature/`, `fix/`, `bugfix/`, `hotfix/`, `chore/`, no `-thr_…` or hash suffix, no leading issue number, capitalised, 220 characters at most). Description: the forge's template if the repository has one, else the commit subjects (30 at most, then "…and N more") with commit bodies of 600 characters at most; 8000 characters at most, cut with a note. Everything is read locally from Git (commits above `origin/<base>`, the template with `git show` at the base, else at HEAD); nothing goes to the forge. The form shows which template was used (or "No template") and the others it found.
- **Templates.** Only fixed places are looked at: GitHub `.github/pull_request_template.md`, `pull_request_template.md`, `docs/pull_request_template.md` and `.github/PULL_REQUEST_TEMPLATE/*.md`; GitLab `.gitlab/merge_request_templates/Default.md` (else the first `*.md` there); Gitea `.gitea/pull_request_template.md` and the GitHub places; Azure DevOps `.azuredevops/`, `.vsts/`, `docs/` and the root `pull_request_template.md`. A file over 64 KiB is not read.
- **Issue numbers.** From the branch name (`123-…`, `issue-123`, `gh-123`, also after `feature/`) and commit messages (`close[sd]`, `fix(es|ed)`, `resolve[sd]` + `#n`). Each gets a "Closes #n" check box, on by default; the line is not added if the text already has one. Azure DevOps gets none: `AB#n` links work items, which are not issues, and the form says so.
- **Draft.** A check box. GitHub gets `draft: true`, Azure DevOps `isDraft: true`; Gitea and GitLab have no draft field at creation, so the title gets their own mark (`WIP: `, `Draft: `), the same one their review writes use. A forge that could not would show the check box off with the reason from `capabilities.ts` and be refused by the server (`PROVIDER_UNSUPPORTED`); none of the four needs that today.
- **Reviewers.** A comma-separated field, checked against the name rule, ten at most. They are requested after the pull request exists, one by one through the existing review request. A failure does **not** undo the pull request: the result is a partial success (`OUTCOME_PARTIAL`) naming each reviewer that was not added and why, in the answer, in the Activity journal and in the notice after the preview. Azure DevOps takes reviewer identifiers (GUIDs); user names are refused before anything is created.
- **Once only.** The preview shows `Draft · yes` and `Reviewers · …`. A preview is spent by its first publish: repeating it creates no second pull request and requests no reviewer again.
- **Agents.** `git_workspace_local` may read `pullDefaults`; `git_dashboard_publish` may create a pull request with `draft: true`, and refuses `reviewers` on a create (`ACCESS_DENIED`). Requesting a reviewer of an existing pull request is a separate action (`review`) that the owner confirms, as before.
- **After review.** A draft mark already typed in the title (`WIP:`, `Draft:`, `[WIP]`, `[Draft]`, any case) is replaced by the forge's mark, never doubled, and the preview shows the title as it will be sent. A template that is a symbolic link (or any entry that is not a regular file) is not read. The commit list starts at the first commit of the branch (the newest 500 messages are searched for issue numbers as well as the first 30), so a long branch lists its beginning. At most 20 issue numbers are offered and written as closing lines; the count of the rest is in `basis.moreCloses`. A year at the start of a branch name (`2024-q4-…`, `2025-01-…`, 1990 to 2100) is not an issue number. A closing statement inside a sentence of the description cannot be taken out by its check box, which is then fixed and says so. GitLab does not show a head for a merge request that has only just been created: it is read again up to three times, 500 ms apart, before reviewers are requested; a head that differs is not waited for.
- Not done: the defaults are read once, for the base the form opens with (changing the base does not read them again); the "and N more" line is English wherever the interface is Russian, being text of the pull request; the CI template pull request (`ciFile`) is unchanged and has no draft or reviewers.
- Not checked: nothing here has been sent to a live forge. Forge behaviour rests on API documentation (Azure's `isDraft` at creation is shown by the pull request object; the Gitea and GitLab title marks are the documented way) and on tests with a stand-in HTTP layer.

## 0.20.0 — 2026-12-05

A check before every commit: secrets, large files and a commit straight onto the main branch.

- **What it looks at.** What the commit would add: the index against HEAD, or for an amend the resulting tree against the parent of the commit it replaces. Three kinds of finding. *Secrets:* file names (`.env` and `.env.*` except `.env.example`, `.env.sample` and `.env.template`; `id_rsa`, `id_ed25519`, `id_ecdsa`; `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `*.jks`; `credentials`, `.netrc`, `terraform.tfstate`) and added lines only, never context: a private key block, AWS, GitHub, GitLab, Slack, Stripe, Google API and Telegram bot tokens by their known formats, an `_authToken` line in `.npmrc`, and `password`, `secret`, `token` or `api_key` assigned a quoted value longer than 8 characters that is not a placeholder (`changeme`, `xxx…`, `your-…`, `<…>`, `${…}`, `process.env…`, `example`). *Large files:* an added or changed file over 5 MiB (`LARGE_FILE_BYTES`), sized from Git's object, not by reading the file. *Protected branch:* a commit made directly on `main`, `master`, `develop` or `trunk`, the same set the branch cleanup keeps.
- **Part not looked at is a finding too (`unscanned`).** When the whole diff is too large or not UTF-8 text, files are read one by one: files past the 2000th, and a file whose diff is cut at 1 MiB, are reported (`too-many-files` with a count, `diff-truncated` with the path) and need the same confirmation as any finding; an agent is refused. A text file that is not UTF-8 (Git shows it as text, e.g. cp1251) is reported as `not-utf8`; a real binary file is left alone. A line over 1,000,000 characters is not scanned and is reported as `line-too-long` with its path and line.
- **Scanning is linear.** Assignments are looked for in the first 4096 characters of a line (key words found by a plain search, names bounded to 64 characters, at most 20 key words per line); known token formats are looked for in the whole line. A placeholder is the whole value (`MyExamplePassword1` is a finding, `${DB_PASSWORD}`, `$VAR` and `process.env…` are not). Unquoted `password: value` and `PASSWORD=value` (12 or more characters, not an identifier or property path, not in `.md`, `.txt`, `.rst`) are found too. Paths Git quotes (octal escapes, tabs) are decoded.
- **Many findings.** Findings are made unique in one pass by key and the result shows the first 200 with a count of the rest (`omitted`, “and N more”); the confirmation hash covers all of them, so hiding some does not change what is confirmed. Unquoted values that are only digits (12 or more), a path (`/`, `./`, `../`) or start with `-` are not secrets; a 40 or 64 character hex value (one case) is a key unless the setting's name has a segment `sha`, `hash`, `digest`, `checksum`, `commit` or `rev` (`commit_sha`, `contentDigest`); a flag whose name ends in the key word carries its value (`--password=…`, `--db-password …`), one whose name goes on (`--password-length`, `--token-file`) does not. The quoted rule is unchanged.
- **A failed check can be retried.** The forms show the reason and a Retry button instead of waiting for ever; Commit stays off until the check is read.
- **A finding names the kind, the path and the line, never the value** — not in the list, the logs or an error.
- **Owner.** Both commit forms (the copy's Changes and the panel summary) read the new `commitCheck` when they open and whenever the staged files or the amend choice change, and list the findings above the button. With findings the button reads "Commit anyway: secrets, large files…" and sends `acknowledged`, the hash of exactly those findings and that tree; a stale hash (the staged files changed) is refused. While the check is read, Commit waits.
- **Agents.** `git_workspace_local` may read `commitCheck` and commit, but cannot send `acknowledged` (like `author` and `amend`): a commit with any finding is refused with `COMMIT_CHECK` and the findings listed without values, so the agent removes them; for a protected branch the text says to commit on a branch, not on main.
- **Where it stands.** In the `localGit` adapter around `commit`, not in the interface or the tool, so every route that makes a commit through it is checked. Other Git commands that create commits (merge, rebase, cherry-pick, revert, stash, and the first commit of a new project from a template) are not part of this check.
- Not done: a project setting for the size limit or for extra secret patterns; ignoring a finding for good; a file that is not UTF-8 is reported but its text is not scanned for secrets.

## 0.19.0 — 2026-12-05

Local Git actions: stash, cherry-pick and revert, amend and force push with a lease, and branch rename, delete and cleanup. They are the owner's, made in the interface; an agent keeps what it had.

- **Stash.** A Stash block in Code → Changes lists the entries (newest first), saves the current changes (tracked files, with untracked files, or only what is staged; a message is optional) and applies, pops or drops an entry, or shows its diff. An entry is named by the hash of its commit, never by `stash@{n}`, which shifts when another is saved or dropped: an entry that moved or is gone is refused (`STALE_STASH`). Drop asks first. Saving with nothing to stash in that mode says so (`NOTHING_TO_STASH`). An apply refused by a local change or an untracked file in the way changes nothing and says so (`STASH_BLOCKED`). A **pop that conflicts keeps its entry** and names the files; the conflict editor reads and resolves them without a merge in progress (their sides are "Current branch" and "Incoming change"), and the entry is dropped by hand afterwards.
- **Cherry-pick and revert** of the commit chosen in History, in a confirmation that names the branch it goes to, with *do not commit, only stage* and, for a merge commit, the parent to take it against (the mainline, required there and refused for a commit with one parent). Refused before Git starts: a merge, rebase, cherry-pick or revert in progress, a head that moved since the confirmation, a cherry-pick of a commit already in the branch, a dirty tracked tree when a commit is made. A pick that would change nothing is rolled back and says so (`EMPTY_RESULT`), never a silent success. A conflict stops in the sequence that Continue, Skip, Abort and the conflict editor already serve; without a commit there is no sequence and the conflicted files are resolved from the status.
- **Amend** is a check box of the commit form: the replaced commit's parents, author and author's date are kept, the message is the last one unless a new one is typed, and the answer says whether the replaced commit was already in the upstream. An amend of a published commit asks first. It is refused in an empty repository, with a sequence in progress, and when it would change nothing. **Commit and push** was already a commit followed by the push dialog and stays so.
- **Force push with a lease.** When the server has commits the copy lacks, the push dialog offers *Force with lease*: the remote branch is replaced only while it is still at the hash shown (`--force-with-lease=<ref>:<hash>`), never without an explicit hash; a branch that moved is refused (`LEASE_REJECTED`) and nothing is overwritten. It is the same dialog, for a local origin and, through the account's preview (which names what is replaced), for a network origin, and the same operation journal.
- **Branches.** Rename and delete are under ⋯ of a branch row (Rename also on the current branch); both take the tip the owner saw. Delete is `-d` (refused for a branch that is not merged); *force* is `-D`, done as one atomic delete at the confirmed tip, which also drops the branch's upstream settings. The current branch and one held by another worktree (`BRANCH_OCCUPIED`) are never renamed or deleted. **Clean up…** previews the local branches merged into the remote's or the local main branch (`origin/HEAD`, else `main`, `master`) or whose upstream is gone, each with why; a gone branch merged nowhere here starts unchecked with a warning. The current branch, branches of other worktrees, the default branch and `main`, `master`, `develop`, `trunk` are kept out and listed with the reason. Deleting the chosen ones works out the candidates again and deletes each by its tip; what it refused is named.
- **Agents.** `git_workspace_local` may read the stash (`stashList`, `stashShow`) and the cleanup list (`branchCleanup`); it is refused (`ACCESS_DENIED`) every new write — stash save, apply, pop and drop, cherry-pick, revert, branch rename, delete and cleanup — and a commit that amends. The rule is one function (`src/core/agent-policy.ts`) tested against every action kind, so a new kind is the owner's alone until it is listed on purpose. `git_dashboard_publish` has no lease.
- Not done: deleting branches on the remote (the cleanup deletes local branches only); an apply of a stash with its index (`--index`); a stash of selected files.
- Git's own pathspec magic is switched on for `git stash push` only (it has no path of ours): its untracked-file cleanup needs it, and the plugin's literal-pathspec rule stays for every other command.

## 0.18.0 — 2026-11-29

A Compose project name for templates.

- Templates of format 1 and 2 may write `{{composeName}}`: the project's name as Compose takes a project name — lowercase letters, digits, `-` and `_`, a letter or a digit first. It is the name lowercased, any other character a `-`, the leading `-` and `_` dropped, and `project` when nothing is left: `My.App` gives `my-app`, `_api` gives `api`, `notes_api` stays. It is derived like `{{holder}}`, not a value to give, and a template may not name a parameter, a constant or a computed flag `composeName`.
- In YAML write it quoted, `name: {{composeName|json}}`: a name such as `2024` or `true` is a number or a boolean there, and Compose refuses it ("name must be a string"); quoted it is a string. In a Makefile or a shell line it goes as it is (`-p {{composeName}}`).
- Different names may give one Compose name (`My.App` and `my-app`); two such projects side by side share a Compose project again.
- Why: a `compose.yaml` without `name:` takes its folder's name, `docker`, so two projects on one machine share containers, volumes and networks, and `docker compose down` in one stops the other. `name: {{name}}` would not do: the name allows capitals, `.` and a leading `_`, which Compose changes on its own (Compose 5.7 makes `My.App` `myapp`). A template that writes `{{composeName}}` needs this version; 0.17.1 refuses it when the templates load: "The scaffold does not render: docker/compose.yaml: unknown name composeName."
- Templates that do not use it render as before: format 1 golden fixtures are unchanged.

## 0.17.1 — 2026-11-29

Small fixes after 0.17.0.

- A template's constant that is not one word is refused with the rule in words ("one word is needed — up to 100 Latin letters, digits or . _ / @ + -, the first a letter, a digit or _"), not with the pattern in lower case.
- A templates folder's loaded templates are reused only for the very same tree: the files are compared, not only their hash, so two trees with one hash never share templates.
- New project: the template picker gives way to its source chip ("from the repository"), which stayed outside the form's column and covered the file list, in Russian most of all. The stand's format 2 probe checks the chip's place.
- The stand's code-review probe answers only once the turn its send starts has begun. The thread Ask agent opened is still in its first turn there (the stand's provider now retries for a while), so the send waited in the queue behind it, and the probe answered before the new turn: an answer the plugin, rightly, does not count as Answered. The probe failed on 0.16.4 too; the plugin's rule is unchanged.

## 0.17.0 — 2026-11-28

Templates of format 2: modules, constants, computed flags and flags that require another.

- `template.json` of format 2 may list `modules: [{id, when?, except?}]`. A module is `modules/<id>/module.json` (format 2: `when`, `rename`, `verbatim`, `ignore`, `editorconfig`, no parameters of its own) and its `files/`. Its files join the template's when the repository is loaded; the module's condition is put before each file's own `when`, and its ignore lines and `.editorconfig` sections are written only while that condition holds. A module and the template, or two modules, writing one path refuse the template when it is loaded, whatever their conditions ("two files have the path …"); `except` leaves the module's file out so the template's is written. `except` takes globs and matches a path as the manifests write it, before values: a renamed `{{name}}.md` is excepted as `{{name}}.md`. A module's condition and a file's own `when` together are at most 10 conditions, and a template with its modules at most 300 files; past either the template is refused with the count.
- `constants` are fixed text values used like parameters (`{{apiPort}}`); `computed` flags are `any` or `all` of the flags before them and work in `when` and in sections. Neither is a value to give, and a name of the common parameters is refused for them as for parameters.
- `requires: {flag: condition}` turns a flag off while its condition does not hold, given or not; it names only the template's own flags, and only conditions on parameters above them. New project hides such a flag and keeps what was ticked: turning the needed flag on again shows it as it was. The values in effect go to the preview, which the server builds the same way.
- A format 2 template is checked with more variants: the defaults and each choice and flag from them, one variant for each distinct `when` of its files and modules, and its own `checks` (at most 16), with no repeats. Format 1 templates keep their variants.
- Two holes closed for every template, format 1 included: a common file and a template's file whose paths differ only in case refuse the scaffold (they would be one file on macOS and Windows; none of the published templates has such a pair), and a project of more than 400 files is refused with the count when the template is loaded, or at the preview once its CI file makes it 401, before anything is written.
- A templates folder is read with `modules/`, and its loaded templates are kept for its tree, so opening New project and each preview do not check an unchanged folder again.
- Format 1 is unchanged: format 1 rejects `modules` ("unknown field modules"); golden fixtures of format 1 (10 variants) render as before; every variant of the 11 published templates renders by this version as by 0.16.4. A template of format 3 asks for a newer Makosh Git.
- The stand's `scaffolds-format2.mjs` probe: the dependent flag hides and comes back in New project, light, dark and Russian.

## 0.16.4 — 2026-11-28

CI for Gradle and Swift projects, the stacks of the Android and macOS templates.

- Two new stacks. **Gradle** by `settings.gradle(.kts)`; it is an Android build when its settings or root build file names the Android Gradle Plugin. **Swift** by `Package.swift`.
- Their built-in CI templates:
  - **Gradle:** JDK 17 (`setup-java`, temurin) and `gradle/actions/setup-gradle`, then `./gradlew check` or `make check`, on GitHub and Gitea Actions. GitHub's ubuntu image has the Android SDK; on Gitea, whose runner's image may not, an Android build also gets `android-actions/setup-android`. Azure Pipelines picks the preinstalled JDK. GitLab CI uses the `eclipse-temurin:17-jdk` image.
  - **Swift:** `swift build` and `swift test`, or `make check`, on a pinned macOS image, not -latest: `macos-26` on GitHub and Gitea Actions (actions/runner-images, 2026-11-28: arm64, Xcode 26.6 by default), `macOS-26` on Azure Pipelines (learn.microsoft.com, Microsoft-hosted agents, 2026-11-28).
- A project gets no CI file, with the reason, when it is Swift on GitLab (GitLab's hosted macOS runners come with its paid plans only), or an Android build on GitLab (no GitLab image has the Android SDK): New project shows it under the files and in its preview, the CLI prints it, and CI/CD → Templates says it, matches no template for that stack and preselects none. A plain Gradle build gets GitLab CI, with `make` installed first when it runs `make check` (the temurin image has none).
- On Gitea Actions a Swift job asks for a runner labelled `macos-26`: Gitea has no hosted macOS runners, so it waits until one with that label is registered. The file says so in a comment above `runs-on`.
- A Gradle or Swift project is found before a `package.json` beside it (hooks, formatters): its CI is Gradle's or Swift's.
- The CI files of the stacks before render as in 0.16.3: the 32 golden fixtures are unchanged. Ten new ones hold the Gradle files (GitHub with and without make, Gitea with Android, GitLab with and without make, Azure) and the Swift ones (GitHub with and without make, Gitea, Azure).

## 0.16.3 — 2026-11-28

The CI a new project gets: one Node.js line, and a read-only token.

- Node.js CI runs Node.js 24, the current LTS line, whenever the project's `engines.node` admits it, the version the web UI of a Go or Python project already got: a frontend alone with `engines` `>=22.12` got 22 before, as the range's lower bound was taken. A range without 24 gets the newest even major it admits (`^22` → 22), else its lowest one (`^23` → 23); `.nvmrc` and `.node-version` pin the version as before, and a project without any gets 24 (was 22). The form's default for Node.js CI is 24.
- The GitHub Actions and Gitea Actions CI files set `permissions: contents: read` at the workflow's top: the job's token reads the repository and writes nothing. Gitea Actions takes the same key (docs.gitea.com, Actions job token permissions). GitLab CI and Azure Pipelines files are unchanged.
- The stand's account-write probe sets the interface to English itself before it reads any label: a probe before it could leave Russian on, and its first run failed then.

## 0.16.2 — 2026-11-28

The CI a new project gets, for web templates.

- A frontend alone in `src/frontend/` is the project's stack: Node.js CI installs it there and runs `make check` at the root. Since 0.16.0 `src/frontend/` was always taken for a Go service's web UI, so such a project got no CI file. It is a web UI checked by `make web-check` only beside another application in `src/`.
- The Python CI templates have the web option the Go ones have: Node.js set up beside Python (`setup-node`, Azure's `NodeTool`) and `make web-check` when there is no `make check`; on GitLab a job of its own on the `node` image, the Python job running `make check WEB=0`. What `web-check` runs is the project's Makefile's business. The Go CI files and the Python ones without the option render byte for byte as before (fixtures of 0.16.1's output).
- `src/` with more than one application besides the frontend gets no CI file from a scaffold; the preview says why and names them, and the CLI prints it.

## 0.16.1 — 2026-11-28

Scaffolds from a templates repository, second of two slices: the repository on GitHub is the source, and the plugin holds no templates of its own.

- **Scaffolds: templates repository on GitHub** (its default is the templates repository README names) and **Scaffolds: branch of the templates repository** (default `main`) name the source. The branch's head is read anonymously from `api.github.com` with the ETag of the last answer; only a new head's archive is read, from `codeload.github.com`, and unpacked in memory: at most 5 MB compressed, 20 MB unpacked, 2000 entries, a depth of 12 and 256 KB a file; a link, a device, an absolute path, `..` or an entry outside the archive's folder refuses it before any content is taken, and nothing is written to disk. Requests go to those two hosts only; a redirect elsewhere is refused before anything is sent. A connected github.com account's token is used only after GitHub's anonymous limit, towards those two hosts, and is in no answer, cache or log.
- The last good revision is kept in the plugin's database, bound to its repository and branch: another repository or branch never reads it. A failed check — no network, GitHub's limit, a broken archive — keeps it and says why in the form. Without the network on the first run New project lists nothing and says so, with **Refresh templates**.
- The revision is checked when New project opens (at most once a minute), with **Refresh templates**, and every 15 minutes by a background service that stops with the plugin. GitHub counts an anonymous 304 against its limit of 60 requests an hour for the machine (docs.github.com, Best practices for using the REST API); four background checks an hour and the form's openings stay well inside it.
- New project shows the repository, the revision (`owner/name@abc1234`), the time of its commit and when it was checked. The preview names the revision; it is made from the revision the form showed, and Create refuses (`SCAFFOLDS_CHANGED`) once the templates moved on, writing nothing.
- Fixed: a template of a templates folder (and `scripts/scaffold.ts`) rendered with the plugin's built-in common files, not with the repository's `common/` (0.16.0). Every template offered now carries its repository's common layer; without a `common/` a template writes its own files only.
- Removed: the four built-in scaffolds and the plugin's own common files and licence texts (they are in the templates repository), and the **Scaffolds: own scaffolds (JSON list)** setting. Its last value stays unused in BB's settings. A scaffold of that list becomes a folder of a templates folder (**Scaffolds: local templates folder**):

  ```text
  JSON list item                                   templates folder
  {"id": "notes", "title": "Notes",               templates/notes/template.json:
   "description": "A notes service.",               {"format": 1, "id": "notes",
   "params": [{"name": "docker", "kind": "flag",      "title": {"en": "Notes"}, "description": {"en": "A notes service."},
     "label": "Docker", "default": false}],           "params": [{"name": "docker", "kind": "flag", "default": false, "label": {"en": "Docker"}}],
   "files": [                                         "when": {"Dockerfile": "docker"}}
     {"path": "README.md", "body": "# {{name}}\n"},  templates/notes/files/README.md       — the body, as the file's content
     {"path": "Dockerfile", "body": "FROM scratch\n",  templates/notes/files/Dockerfile      — its "when" is the manifest's "when"
      "when": "docker"},
     {"path": "run.sh", "body": "...",               templates/notes/files/run.sh          — "executable": true is the file's mode (chmod +x)
      "executable": true}]}
  ```

  `ignore`, `editorconfig` and `ci` move into `template.json` as they are; labels become `{"en": …, "ru": …}`. A `common/` folder beside `templates/` gives every template the files of every project (licence, AGENTS.md, .gitignore); without it a template writes its own files only.
- The plugin database's migrations are one list (`migrations.ts`); the review's statements keep their numbers.
- A new stand-in GitHub on the stand (`fake-github.mjs`, behind a proxy the stand's BB is pointed at; other hosts pass through it as before) and a new probe, `scaffolds-github.mjs`; `run.sh` needs `SCAFFOLDS_REPO`, a clone of the templates repository. `scaffolds.mjs` and `scaffolds-python.mjs` make their projects from it and compare the common files with its `common/`.

## 0.16.0 — 2026-11-28

Scaffolds from a templates repository, first of two slices: the format, its loader, a local folder as a source and a CLI.

- **Scaffolds: local templates folder** reads a folder in the layout of the templates repository: `common/template.json` and `common/files/` for the files every project gets, `templates/<id>/template.json` and `templates/<id>/files/` for each template. The manifest (format 1) names the template and labels its parameters in English and Russian, and lists by glob the files written under a condition, renamed, or copied verbatim, with the `.gitignore` lines, `.editorconfig` sections and CI values the template adds. A manifest of a newer format, an unknown field, an id unlike its folder or a template that does not render is refused with the file and the reason; the others are still offered. A broken common layer refuses every template.
- The folder is read on its host without following links, `.git` and anything outside `common/` and `templates/` left out, within 256 KB a file, 2000 files, 20 MB and a depth of 12.
- Any `{{` in a template that is not a value or a section refuses it, naming it: a file that writes `{{ }}` itself (a Vue template) is listed under `verbatim` and copied byte for byte. `${{` stays as it is.
- Binary files (icons) are kept as bytes; a binary file that is executable or sits in `scripts/` is refused.
- New project shows a template's title, description and labels in the interface language.
- `scripts/scaffold.ts list|variants|render` lists a templates folder, enumerates each template's variants and renders one into a new folder with its CI, on the plugin's own engine and loader, for the templates repository's CI.
- The CI templates find an application in `src/<role>/` when the root has no stack: they install and test there and run `make check` at the root. A project made from a scaffold gets that CI too, and a web UI in `src/frontend/` beside a Go service is checked by `make web-check` rather than taken for the stack.

## 0.15.1 — 2026-11-28

Fixes to the scaffolds on a machine with an older uv, and to the CI a new project gets.

- The Python scaffolds' `required-version` is the lowest uv with what their pyproject uses — 0.5.14 (`[tool.uv] package` came in 0.4.0, `[dependency-groups]` in 0.4.27, `required-version` in 0.5.14) — not the version they were checked with (0.13.10), so a project made on a machine with uv 0.12 syncs at once.
- An empty description leaves no empty paragraph in the README, README.ru.md or AGENTS.md of a new project.
- The CI templates install uv and Poetry at pinned versions (uv 0.13.10, Poetry 2.5.2), as their actions are pinned.
- The Gitea stand-in deletes a branch, for the clean-up of the CI templates' live check run against it.

## 0.15.0 — 2026-11-28

Scaffolds, first of five slices: Python.

- **Django site (uv or Poetry)** — a new scaffold: Django 6.1 with settings from the environment (a key of the run only with `DJANGO_DEBUG=1`), one app with a health view, Ruff, mypy strict with django-stubs, pytest-django, and `make check` with the migration check (`makemigrations --check`) and the system checks; `make deploy-check` runs `check --deploy`. Celery (with the Redis broker), Docker (gunicorn as a non-root user, compose with a worker and Redis) and pylint with pylint-django and bandit by flags. On uv, or on Poetry for older projects with Poetry's CI (GitLab or another forge).
- **Python service (uv)** has an aiogram Telegram bot: a router built per dispatcher, the token from the environment, and tests on aiogram's in-memory fake Telegram with pytest-asyncio.
- The scaffolds' own parameters are labelled in the interface language, the three earlier scaffolds' too.
- A project with `[tool.uv]` in its pyproject and no lock file yet is a uv project for the CI templates.
- `package-lock.json` carries the plugin's version again; its dependencies did not change.
- A new stand probe, `scaffolds-python.mjs`, makes a Django project on Poetry with Celery and GitLab CI, and an aiogram bot, through New project.

## 0.14.8 — 2026-11-28

What R8 left: the writes through an account are checked on the stand and live; no new features.

- A new stand probe, `account-write.mjs`, runs a copy's writes through its account: on a network origin, Push, Fetch and Create pull request open the server's preview and write only after Confirm, each reaching the Gitea stand-in exactly once; a push without the credential fails and only a new preview tries again; a copy not linked is told to link it and nothing is written; Connections lists the writes. The Gitea stand-in serves stand/beta over Git once that probe has made it.
- The panel probe compares the copy's place with the stand's own machine ids from BB, not with a pattern.
- A copy not linked to an account repository gets NO_ACCOUNT_LINK before anything is prepared: tested.
- Link to thread in a pull request's ⋯ menu is in the interface language.

## 0.14.7 — 2026-11-28

The new interface, eighth and last slice: the panel beside a thread.

- **Git beside a thread** is one tab. The separate Git History, CI/CD and Review tabs are gone: their screens open inside it, with a way back. Its head: the copy and its forge, Pull and Push N (asked first), the branch → the pull request's base or the upstream, ↑↓. The summary, in parts that fold: Changes (files with the index box, a commit message and Commit N), Pull request (state chips, Open), CI (jobs as chips, the error lines, Fix with agent, Re-run after a confirmation, Log), Review (open comments, Open the review), History (commits not pushed, the last one's time). The agent's access is chosen under it.
- The thread header's Review and Git History buttons, the Review palette commands and the Review row of the thread's Info open the Git tab on their screen.
- **Pinned copy**: the same panel under "Pinned copy · not this thread's working copy", with Unpin. **Pinned pull request**: its page, narrow, under "Pinned pull request · repository · forge", with Unpin. Both are in the interface language.
- The panel fits from 420 to 640 px: it is the container its screens' narrow layouts follow (the copy's Code, the run, the pull request page, the history).
- **Remote repositories** (Connections → ⋯), the last screen in the old interface, is gone with its menu item; its old address opens the Catalog's Remote tab. What only it had moved: a copy's page fetches from and pushes to a network origin through the account the copy is linked to, after the server's preview, and **Create pull request** in its head opens one from the branch the same way; **Pin as a tab** is in a pull request page's ⋯ menu, now in the interface language; **Publication activity** is at the bottom of Connections. A write through the account is tried once per preview (after a failure only Close is left); an outcome the server could not learn says to check the remote; its preview names the machine. Create pull request shows only for a linked copy, its base starting from the branch the upstream tracks, else main. Its repository list, clone and pull request actions were already in the Catalog and on the pull request page.
- A new (untracked) file's diff in Changes is the numbered flat diff, not the raw patch; History's uncommitted changes count an untracked text file's lines (+N −0) and say "binary" only of a binary one — a file not counted (past 200 untracked, or unreadable) shows no counts; untracked files are counted eight at a time.
- The copy's place in the Code bar names the machine, never its id, or nothing; on a narrow screen only its mark shows, the machine and path in its tooltip, and a long path ends in an ellipsis.
- A file chosen in the panel's summary opens Code with that file shown. Unpin says so when the tab is no longer open. Pinning a pull request already pinned — by a pin of 0.14.6 too — selects its tab instead of opening a second. The thread header's Review and Git History buttons are labelled in the interface language.
- Probes wait for conditions, not for time: the GitLab stand-in fails a pipeline when the My PRs probe asks and that probe waits for the toast; the overview probe waits for the saved view after a reload; the review probe measures 768 px after the pull request's heading.

## 0.14.6 — 2026-11-28

The new interface, seventh slice: Catalog, Connections and Settings.

- **Catalog** has the head of every section (the projects folder and how many accounts, the search, New project…, Refresh) and two tables as tabs. **Local**: project and path, category, branch, state (changed files, ahead, behind, clean, or the failure) and remote with its forge; the branch and state of the first 50 projects are read when the catalog opens. Status, Fetch and Pull act on the chosen ones, Fetch and Pull after a dialog. **Remote**: repository with its forge and accounts, where it is cloned, Open or Clone…, an account filter, and the open pull requests of the chosen ones under the table.
- **Clone** is one dialog: the machine, the category as a segment, the folder name and the path that will be made; Clone… asks the server for its preview (account, address, destination), shown in the same dialog with Back and Clone.
- **New project** is a page with its path (Catalog › New project) in three columns: the form (scaffold with where it comes from, category, folder name, the scaffold's parameters, the common files, CI as a segment, the first commit's author, the repository on a forge), the files, and the chosen file's numbered text with where it goes and **Check project…**. The common fields are named in the interface language.
- The New project preview no longer promises the macOS Keychain on a machine without it: the host says whether its Git has one, and elsewhere the preview says the repository is made empty; creating then asks no Keychain, and the note says to set origin, add the credential, push main and link the repository by hand.
- **Connections**: each account with its forge, login and server, **Check** (a new server call that signs in with the stored token and keeps only the answer: nothing of the token is stored, and a token changed in the settings forgets it) and its state as a chip; the servers of the projects folder's remotes with their account, or Connect. The connection wizard has three steps — Server type (an address, or one of six server types as cards), Access, Check — in the interface language.
- **Settings**: the plugin's own settings section in the interface language with the main settings in groups and the test notification, written through a new server call that takes only these settings and refuses a change no part of the plugin owns.
- A copy's Issues and Variables tables are in the interface language: columns, states, the state filter, New issue, Refresh, GitLab's variable flags and the known notes.
- The catalog's projects folder and the path a clone or a new project makes are shown from `~`, whole in the tooltip.
- History keeps its search and All branches / Current only while you leave the tab and come back; the AI review dialog gives back what was typed when it was closed by Escape or the backdrop, until a run starts; the form that links a working copy to an account's repository by hand is translated.

## 0.14.5 — 2026-11-28

The new interface, sixth slice: Reviews and History.

- **Reviews** has the head of every section with Refresh and one table: working copy, what is reviewed, comments (open of all), the agent (answers waiting for you, or when the comments were sent and how many wait for an answer), the last AI review (running with its model, done with its findings, failed, or not run) and when it was updated; a row opens that review. Reviews of working copies that are gone stand below with Delete, which asks in a dialog. The review's view is named in the interface language.
- **History** has one bar: Find in loaded commits, **All branches / Current only** (only the loaded commits reachable from HEAD), the count and the branch, Refresh. Rows carry the graph, branch and tag chips, the subject and who and how long ago; the day headings are gone. The chosen commit shows its subject, the hash to copy, author and when, parents, the files changed with + and −, and the chosen file's diff numbered like the review's, painted by language, with Wrap lines.
- **A copy's Review**: one bar with the view, files and lines, Unified / Side by side, **View ▾** for the switches and the rarer actions, Find, **AI review** and **Send to agent N** as the main button. The files stand on the left with a box to mark each Viewed (the mark moved from the file's head) and their open comments, the threads no longer on the diff under them with Show. A file's head has its open comments, Open, Revert…, Explain and Comment on file. A comment's box chooses its severity as a segment, says where it goes, and has Comment, Suggest a change and Cancel; threads show the author with the severity and the delivery as chips.
- **AI review** is a dialog: review or summary, focuses as chips, what else to look at, the model, and the note that the agent may still edit files.
- Every word of these screens follows the interface language; a small shared menu (▾) serves View and CI's Ask agent.
- The AI review dialog is not a modal one, under a backdrop of its own: BB's model picker opens its list over it (a modal dialog would hide the list behind it).
- An AI run's threads are marked with the run (a new column), so a review's findings are its own and not an explanation's or a later agent's; sends are indexed by review, and the Reviews page reads in three queries however many reviews there are.

## 0.14.4 — 2026-11-28

The new interface, fifth slice: CI/CD.

- **CI/CD** has the head of every section (the repository filter, All / Active / Failed, Refresh) and one line of numbers — running, queued, failed and how often the finished runs shown succeeded — in place of the four tiles. The table: run (workflow, number, title), repository, state as a mark and a word, branch, event, when it started and how long it took, in the interface language. A row opens that run, addressed as `<copy>/actions/<run>`.
- **A run** is a page of its own with its path (CI/CD › repository › run), its title and state, Open on the forge and Copy link, what it ran on and how long; the actions in one row: Re-run failed jobs (the main one), Re-run all or Cancel, **Ask agent ▾** (start the investigation, or choose the model in the composer), **Send to threads** in a dialog, and Run with inputs. The jobs say how long each took, the chosen one its steps; the log has a filter, **Follow the end** as a switch, Copy log, and the line it opened on.
- **Run workflow** is a dialog: workflow, branch, inputs (yes/no inputs are switches), then what the server will send, read from its own preview after the form rests, and one **Run** that sends exactly that preview. A change prepares a new one, and a copy keeps only its latest run preview, so editing the form never uses up the server's 32 previews; a refused or expired preview is asked for again by Run.
- A copy's **CI/CD** tab: All / Active / Failed, **Notify about failures** (a switch that opens the choice of threads), the forge and account (click it to change the connection), Templates, Run workflow and Refresh; Newer and Older under the table.
- **Templates** (`<copy>/actions/templates`) stand in three columns: the list — built-in, then your own, the ones that fit the stack marked and the refused ones with their reason — the chosen template's values and where it goes, and the file with its lines numbered, what will happen and **Create branch and pull request**.
- Pull request page: Send of an agent's draft is the main button in the primary colours (a probe caught it mid-transition); a thread under a diff line says Waiting for you on your own pull request and when in relative time, with the exact time in the tooltip; the title's edit is a pencil icon and Open on the forge a ghost button with the external-link mark; the review outcome keeps to one line in Russian. The bell is BB's own bell icon.

## 0.14.3 — 2026-11-28

The new interface, fourth slice: My PRs and the pull request page.

- **My PRs** has the head of every section (accounts and when it was read, search, the alert settings, Refresh), its tabs as tabs with their counts, new alerts in one line with Mark as seen, and chips that count CI failed, Conflict, Changes requested, Unanswered and Ready to merge and filter the rows by one of them — they replace the four tiles. Rows are grouped by repository with its forge, say their states in words beside a coloured edge, and show when they were updated.
- **The pull request page** has a path back to My PRs, its place in the list, the title with its state, Open on the forge and ⋯, and the branches it merges. Overview: description and discussion, and beside them what keeps it from merging (CI with how many checks passed, the review with approvals and unanswered comments, conflicts), each line leading to its tab; reviewers; the merge, with what the forge may still hold it for in words (the button stays the forge's to refuse); Fix all with agent. Checks: a table, a failed check opened on its errors. Files: unified or split, wrap, the files beside the diffs. Commits: a table with the hash to copy and each commit's CI. Comments: open, resolved or all threads as rows; an agent's draft answer stands in the reply's place with Send (after the confirmation), Edit and Discard; your review (outcome, summary, the line comments it takes) and the participants' reviews beside them.
- Projects: a copy's path ends with an ellipsis where it does not fit; Changes hides an empty Not staged.

## 0.14.2 — 2026-11-28

The new interface, third slice: Projects and a copy's page.

- **Projects** is one table of the attached copies by category — the folder below the projects folder (Personal, Work), named relative to it in the sidebar too, with the full path in the tooltip. Each row: branch, changed files, ↑↓ or never published, my open pull request of the branch with its state, the last CI run of the copy's branch; the machine and path under the name (worktrees of one repository share its pull requests and runs). Views with counts: All, Need attention, With changes, My PRs, CI failed. Search by project, branch, upstream or repository; the heads stay on one line in both languages and the table scrolls inside the page. Chosen rows are fetched or pulled together; a pull that could not fast-forward says so, and a source not read is named above the table. `project/<id>` is the same table for one project, `project/` the copies of no project; the old tables of copies are gone. No commit column: a copy's status carries no commit message or time.
- **Overview** filters by category in its head (All / the categories): copies of that category and pull requests of their repositories; pull requests with no attached copy only under All. What keeps a pull request from merging has its icon by sense: failed, waiting, or for someone to do; nothing in the way is a check.
- **A copy's page**: the head with branch, ↑↓, **Fetch**, **Pull** and **Push** — Push says in a dialog what it pushes where (it used to be a browser confirm). Sections are tabs (Code with its number of changed files, History, Review, CI/CD, Issues, Variables). Code is redone: **Changes** in two columns without frames — staged and not staged files with check boxes and Stage all / Unstage all, the diff flat with each hunk's action under it and Open in review, outgoing commits, and the commit at the bottom with the author as one line and Commit / Commit and push; **Branches** as a table (tracks, sync, last commit from the same `for-each-ref`) with search, local / remote, a comparison of two branches and Create branch in a dialog; **Worktrees** as a table with Create worktree in a dialog; **Activity** in words with result chips and relative times. Its own History view is gone (the History tab has the graph). These parts follow the interface language.
- Dialogs stand in the middle of the window with a 12px radius; the CI, catalog and merge confirmations used to open in its top left corner.
- The projects tree shows each project's short state from its copies' local status: ↑ to push, ↓ to pull, changed files. Paths are shown from `~`.
- **Ask an agent** on an issue opens BB's composer with the issue's title and text fenced as data.

## 0.14.1 — 2026-11-28

The new interface, second slice: the overview.

- **Overview** opens the Git panel. As a list it shows what needs your action (CI failed in your pull request, a review asked of you, a merge conflict, changes requested, open threads), what you can finish (ready to merge — green CI and an approval, as the forge reports them; commits not pushed or a branch never published) and what goes on without you (CI running, a copy behind origin); the chosen item's details say what keeps it from merging and lead to the page where its action is. As a board it shows the same objects by stage — local (unpushed, never published or behind origin), PR open, in review (including reviews asked of you), ready, merged this week — each card with its state as a word and the row's action, under CI now: what runs and what failed within a day, with a way to all runs. `j`/`k` move through the list, Enter opens the item.
- It reads through the plugin's existing calls: My PRs' Open and Review requested tabs, CI/CD's overview and the status of up to 50 attached copies (Merged only when the board is shown) — on opening, that is the requests of those pages together. A complete read is kept for five minutes; Refresh reads again. It writes nothing itself. A source that does not answer is named and the rest is shown.
- **Overview opens as** (List / Board) is a setting; the view chosen in the overview is kept. Projects moved to their own place in the sidebar.
- The first line of a language's first diff is highlighted: each grammar is compiled once before its first line, which used to run out of its time and come plain.

## 0.14.0 — 2026-11-27

The new interface, first slice: its system and the side column.

- **One navigation.** The Git panel's sidebar now holds every section — My PRs, CI/CD, Reviews, Projects, Catalog — with their counts (new alerts, open comment threads, connected accounts), the projects folder tree with each project's sources and actions (⋯), Connections and the language. The row of section buttons above the projects and the breadcrumbs that served as navigation are gone. `/` puts the cursor in the sidebar search.
- **Connections** is a section of its own: the connected accounts, **+ Add connection** and the accounts' repositories.
- **Russian and English.** The interface language follows BB's until RU or EN is chosen in the sidebar or **Interface language** (As in BB / Русский / English) in the plugin settings; the choice is kept for every window. The sidebar uses it now; each section follows as it moves to the new interface.
- **Colours from BB's theme.** Status colours and their tones are derived from BB's background, so they hold 4.5:1 in BB's light and dark modes and in every palette BB ships (Catppuccin, Dracula, Gruvbox, Nord, Solarized), with no theme of the plugin's own.
- Dialogs keep the keyboard focus inside and give it back to the button that opened them; Escape in a dialog closes the dialog only (it used to close the whole Git panel behind it). The catalog's check boxes no longer stretch across their row.

## 0.13.2 — 2026-11-27

The token of a new repository in the Keychain.

- **New project…** with a repository now saves the account's token in the macOS Keychain for that repository's exact address and the account's username, right after the forge has made it with this account, and then pushes main. The token reaches the helper on stdin of the host's own `git credential approve` only — not arguments, environment, `.git/config`, logs or error text — so the push finds it and macOS does not ask for access.
- The preview says so before confirming; the activity log records that the entry was saved (or why not), without its value.
- The entry is read back through the same `git` and helper (`git credential approve` reports success whatever the helper did). If the Keychain did not keep it, main is not pushed: the repository stays empty with origin set, and the answer names the reason and what to do. A repository whose creation was not confirmed gets no entry.

## 0.13.1 — 2026-11-27

A new project's repository on a forge.

- **New project…** can also create the repository with a connected GitHub, GitLab, Gitea or Azure DevOps account — in the account's own namespace, an organization, a GitLab group or an Azure project — and push main to it. The repository is **private** unless Public is chosen; a public one is spelled out in the form and in the preview. An Azure repository takes its project's visibility, which is checked against the choice before anything is made.
- The first push goes the way fetch and push do: origin is the plain clone address, and Git takes the HTTPS credential from the macOS Keychain entry for the new repository's path (add it before, or push main from Git later). No token reaches the remote address, `.git/config` or a command line. Afterwards main follows origin/main and the copy is linked to the repository.
- A step that does not go through leaves the project made and says what is left; a lost answer is told apart from a refusal. Creating the repository and pushing are recorded in the publication activity.
- `MAKOSH_GIT_CA_FILE`, when set for BB, is the CA bundle HTTPS Git verifies forges against (a self-hosted forge on a private CA).

## 0.13.0 — 2026-11-27

Scaffolds: new projects from a skeleton.

- **New project…** in the Catalog: a scaffold, a category of the projects folder and a name, its parameters, the CI of a chosen forge and the commit author; the files are listed and can be read before anything is written. After a preview, the folder is made with git init on main and a first commit, and the copy is attached in Git. Only a new folder inside the projects folder, never inside another project; a failed step removes the folder again.
- Built-in scaffolds: **Python service (uv)** (a plain asyncio service or FastAPI, Docker optional), **Go service with a web UI** (golangci-lint and govulncheck pinned, React + Vite + TypeScript in web/ and Docker optional) and **BB plugin** (server with an RPC, optional app page and host entry, core and UI kept free of host code, typed ESLint). Each was generated and passed its own `make check` with the pinned versions.
- Every scaffold gets the common files: LICENSE (MIT, Apache-2.0 or none), SECURITY.md, README.ru.md, AGENTS.md and CLAUDE.md, .editorconfig, .gitattributes, .gitignore (`.env*` but `.env.example`, `.zed/`), CHANGELOG.md and THIRD_PARTY_NOTICES.md; CONTRIBUTING.md and CODE_OF_CONDUCT.md by choice.
- The CI file comes from the 0.12 templates by the stack of the generated files and calls `make check`.
- Own scaffolds in the same JSON format from the **Scaffolds: own scaffolds** setting or a folder on the machine. Free text goes as it is only into Markdown, LICENSE and NOTICE, quoted with `|json` into other files and never into shell, Make or Docker files; no file goes into `.git` or is a `.env` other than `.env.example`; a scaffold with secret-like text, or that does not render with every choice, is listed with the reason and not offered.
- CI templates: Corepack is installed before it is enabled (Node.js 25+ ships without it); uv uses `--locked` only with a committed `uv.lock`; a root Makefile with a `check` target is what CI runs; a Go project with web/ gets Node.js for it (a job of its own on GitLab).

## 0.12.0 — 2026-11-27

CI templates.

- **Templates** in the Actions tab: the stack is read from the copy at `origin/<default branch>` as last fetched, else at HEAD (Node.js with its package manager, Node version and scripts; Python with uv, Poetry, pip or a bare pyproject and pytest; Go with its version; Rust; a Dockerfile), and the templates of the linked forge that suit it come first.
- Built-in templates for Node.js, Python, Go, Rust and a Docker image build on GitHub Actions, Gitea Actions, GitLab CI and Azure Pipelines. They hold only the pipeline and its parameters: no secrets, nothing deployed or pushed.
- Own templates in the same JSON format from the **CI templates: own templates** setting or a folder on the copy's machine (**CI templates: folder of own templates**). A template that does not render with its defaults, or carries a private key, a token, an address, an IP address or a `.env` file, is listed with the reason and not offered.
- The form shows each parameter and the file as it will be written; a value that does not fit its parameter is refused before anything is sent. **Create branch and pull request** renders the file again on the server, previews the new branch from the default branch's head, and after confirmation commits the file there through the forge's API and opens the pull request. The branch must be new; a template writes only where its forge reads CI files. If a branch was left by a failed write, the outcome names it (on GitHub a branch whose file was refused is removed again).
- On GitHub, writing a workflow file needs a token with the `workflow` scope.

## 0.11.0 — 2026-11-27

The project catalog.

- **Каталог** in Git: the projects of a machine's projects folder (by the rules of the Projects folder setting) and the repositories of every connected GitHub, GitLab, Gitea and Azure DevOps account in one list. A repository a local project has as a remote is marked **cloned**, with its folder; one seen by two accounts is one row. An account that does not answer keeps its last listing and says so.
- **Clone…** asks every time for a category (a folder of the projects folder that holds projects) and a name, then previews the clone before it runs.
- **Status, Fetch, Pull** for chosen local projects, one answer each; fetch and pull are confirmed with the list of projects, and pull only fast-forwards a clean branch behind its upstream. SSH remotes are reached with your SSH keys in batch mode (it never asks), HTTPS ones with the connected account of their server; only projects inside the projects folder are touched.
- **Open pull requests** of chosen repositories, listed together and opened in Makosh Git.
- A merge or rebase that took in a commit which reached the branch while it was being confirmed says which, with **Abort** while it is in progress or **Undo** once done.
- Ported from GitWand gitwand/v0.2.0 (MIT): the remote key, reading remotes from a Git config and the merge of listings.

## 0.10.0 — 2026-11-27

Merge, rebase and a conflict editor.

- **Branches** lists local and remote-tracking branches with **Merge into** the current branch and **Rebase onto** (an ordinary rebase, not interactive). The confirmation says beforehand how many commits come and which files will conflict (Git's merge-tree, without touching the tree); a merge can fast-forward or always make a merge commit. Both start only on a clean tree at the head that was shown, and ask for a Git author where the copy has none.
- **In progress:** a bar for a merge, rebase, cherry-pick or revert left in progress, with its step (commit N of M), its conflicted files, **Continue**, **Skip** (rebase, cherry-pick) and **Abort**, each confirmed.
- **Conflict editor:** each conflict side by side with the base, answered by one side, both in either order, the base, picked lines or typed text; the result can be edited as a whole before **Save and mark resolved**, which writes it over the file as it was read and stages it. A file one side deleted, or that is not text, is taken whole from a side or deleted.
- A rebase keeps each commit's author; Git never waits for an editor; conflict markers are written in the zdiff3 style.

## 0.9.4 — 2026-11-27

The three remaining differences from bb-github-pr-dashboard, on the owner's decision.

- **Alerts across BB:** new My PRs alerts show as toasts anywhere in BB, with **Open** to the pull request in Makosh Git (My PRs for the test alert), while **My PRs: show alerts as toasts** is on; Git's navigation entry shows the unread count while **My PRs: show the unread count** is on.
- **Prev / Next** and **N of M** on a pull request opened from My PRs, beside the [ and ] keys.
- **Comments:** **Unresolved / Resolved** with their counts, and **N waiting on your reply** on your pull request (**N answered by the author** on someone else's). Drafts of your unsubmitted review stay on Files.
- **Apply suggestion** keeps a file's mode under a strict umask (a 0755 script became 0700 under umask 077).
- Ported from bb-github-pr-dashboard (MIT): the alert toasts and badge, and the Comments filter.

## 0.9.3 — 2026-11-27

The pull request page and My PRs catch up with bb-github-pr-dashboard, so it can be removed.

- **Pull request menu (⋯):** Refresh, Copy link, Copy PR number, **Link to thread…** (sends the pull request to a thread as context), **Ask a question** and **Explain this PR** (BB's composer with the pull request as context). The branch name copies on click.
- **Delete** your own comment, after a preview: GitHub, GitLab and Azure DevOps; on Gitea, discussion comments only (its API does not delete review comments).
- **Markdown and Jira:** descriptions and comments render as Markdown; Jira keys of the projects a pull request names (in its title, branch or a Jira link) link to BB's My Jira when it runs, else to the Jira site.
- **Files:** a file list with each file's open comment threads, **Side by side** (kept), **j / k** through files and **n / p** through open comments. A thread on Comments shows its diff fragment and **Show in diff**.
- **Syntax highlighting** with Shiki on the pull request's Files and in Review, in BB's code theme (light or dark, following it). It loads with the first shown diff, paints a file once it nears the screen, fetches one grammar per language from the plugin's server and leaves folded, deferred and large changes (over 2,000 lines) plain, as it does any diff it fails to paint.
- **My PRs:** tiles on Open (CI failing, Unresolved comments, Changes requested, Ready to merge), **Updated N ago**, **Collapse all / Expand all**, **Showing the N most recently updated of M**, search over the whole Merged or Closed history on GitHub (up to 1,000), and coming back from a pull request on the same tab, search, row and scroll.
- **Notifications** in the plugin's settings sends a test alert; the bell in My PRs opens them.
- A plain click on a github.com pull request link anywhere in BB opens it in Makosh Git (with a github.com account connected).
- **Fix with agent** starts a new thread on the machine of the project's working copy, not the project's first environment.
- New dependency: Shiki 4.6.0 (MIT). Ported from bb-github-pr-dashboard (MIT): the Jira links, the link listener, the tiles and list notes, and the notification test.

## 0.9.2 — 2026-11-27

The rest of diff-review, so it can be removed: its parity checklist has no "missing" row left.

- **The view:** Review remembers the picked view and its switches per thread tab or working copy; a first look at an empty uncommitted view shows the branch's commits instead; **Side by side**; the commit view lists HEAD's recent commits; **Any file** comments on any file of the copy, changed or not.
- **Following the copy:** an edit, a stage or a commit reloads the Review by itself (a watch on the copy's host while the Review is on screen). Patches come in batches of 25 after the file list, with Retry; changes over 2,000 lines start folded.
- **Files:** **Viewed** marks (cleared when the file's change moves on; a viewed file folds), **Open** in BB's preview, **Revert…** a file or chosen hunks in the uncommitted view after confirming, and files left out by **Line review: files to leave out** and the copy's `.diffityignore` / `info/diffityignore`, counted in the stats.
- **Moving around:** **Find** (⌘/Ctrl+F, Enter / Shift+Enter, Match case), **Go to** a file, comment or view (⌘/Ctrl+P), previous and next comment, and palette commands for the Review's actions.
- **Kept per tab and view:** unsent comments, folds and scroll; drafts on files a view no longer shows are listed apart.
- **Comments** render as Markdown (BB's chat rendering). **Clear review** deletes a view's threads and closes its AI runs. **Line review: colours for colour blindness** shows blue and orange.
- **Reviews** in Git lists every review with its open threads, with a count on the button; reviews of detached copies can be deleted. A **Review** button in the thread header and a row in the thread's Info. `bb git-dashboard review open [file] [--view …] [--thread …]` opens a thread's Review in the window that shows it.
- **Pull requests:** threads sent with **Fix with agent** are mirrored, so the agent answers each by id; its answers wait under the thread as drafts to **Post**, **Post and resolve**, **Edit** or **Discard**. Fix with agent now names the host of the new thread's worktree (it failed when it had to start a thread).
- **@reviewer** that cannot start a reviewer (no BB project and no thread on the copy) says why at the comment.
- Ported from diff-review (MIT): the revert, watch, ignore, view memory and state, commands, find, Go to and Reviews page parts.

## 0.9.1 — 2026-11-27

AI runs of the line review, the second part of taking over diff-review (0.9.2 brings the rest).

- **AI review** in Review: an agent reviews the view, with focuses (Security, Performance, Correctness, Naming, Tests, Types) and your own instructions, or summarizes it, in a thread of its own on the working copy, a child of the reviewed thread when there is one. Its comments arrive as line, file or whole-diff threads signed by its provider.
- **Explain** on a file, or on selected lines, starts a run that leaves the explanation as a comment there.
- **@reviewer** (or @agent) in a comment asks the view's reviewer: the question goes to the latest open review run's thread as a new turn, or starts a reviewer.
- **Fix in a new thread** in Send to agent sends the chosen threads to a new thread on the copy instead of an existing one; it answers them like any thread they were sent to.
- **AI runs** under the toolbar: each run's state, Open thread, and Close, which archives its thread and takes away its rights. A run that should not edit lists the files that changed on the copy while it ran.
- The picker is BB's own provider, model and reasoning picker, reading the catalog where the run starts. New settings: **Line review: provider for AI runs**, **model for AI runs** and **permission mode for AI runs** (Approve for me or Accept edits; full mode where the provider lacks it).
- An AI review run may answer every thread of its review. Runs comment with `git_review_comment` and `git_review_general_comment`, or `bb git-dashboard review comment`; a comment off the diff is refused with the lines the diff shows.
- Ported from diff-review (MIT): the run prompts, @reviewer mentions, the run service, store and tools.

## 0.9.0 — 2026-11-27

Line review, the first part of taking over diff-review (0.9.1 brings its AI runs, 0.9.2 the rest).

- **Review** in Git for each working copy, and a **Review** tab in threads: uncommitted, staged or unstaged changes, a branch's commits or all changes since a base (the copy's default branch when left empty), one commit, or a range `a..b` / `a...b`. Hide whitespace, only files with comments, wrap lines.
- Comment on a line (Shift+click for a range on one side), a file or the whole diff, with a severity (must fix, suggestion, nit, question). Threads follow their code as it moves and are listed apart when it is gone. Reply, resolve, dismiss and reopen; edit and delete your own comments.
- **Suggest a change** adds a suggestion block seeded with the commented lines; **Apply suggestion** writes it over those lines of the working file, only while the file is as the view read it, and resolves the thread.
- **Send to agent** puts the chosen open threads, with the commented code and a review summary, in a thread working on the copy (the current one in a thread's tab). Each thread then shows Sent, Answered or No reply.
- The agent answers each thread from that thread: `bb git-dashboard review list|reply|resolve|dismiss` (text as base64 through stdin) or the `git_review_*` tools; answers from any other thread are refused. The git-dashboard skill describes it.
- The whole `bb git-dashboard` CLI is declared with BB's command parser: `--help` at every level, usage errors with codes, and `--json` error envelopes. `ci list --active --failed` together is now refused instead of showing the failed runs.
- **Edit description** on a pull request's Overview, previewed and confirmed: 0.7.0 listed editing the description, but only the title had a control.
- Ported from diff-review (MIT) with diffity's parts (MIT): anchors, patch lines, suggestions, ranges, the host's diffs, the store, the send prompt and the review CLI, with their tests.

## 0.8.0 — 2026-11-27

Parity with git-history and github-actions, so both can be removed.

- **History in a thread:** a Git History tab in the thread panel's New tab, and a Git History button in the thread header when **History: show a Git History button in the thread header** is on.
- **History:** Find in loaded commits by subject, hash prefix, author, e-mail or ref, with the match count; Enter and Shift+Enter step through matches. A Refresh button. Commits grouped by day (Today, Yesterday, weekday, date) under sticky headings with their count. At most three refs per row, the rest as "+N". Conventional-commit prefixes are marked. **History: draw branch and merge lanes** turns the graph off. Patches have Wrap long lines, +/− counts and "N changed lines". A patch over 1.5 MB is cut at a whole line and says so instead of failing.
- **CI/CD in a thread:** a CI/CD tab for the thread's working copy, with **Send to this thread**.
- **CI/CD overview:** **CI/CD** in Git lists the latest runs of every linked repository, with an All repositories filter and Running, Queued, Failed and Success rate tiles; the tiles also head each repository's runs. Durations tick while a run is active.
- **Logs:** a line filter with its count, Copy log, Follow the end, Open job on the forge.
- **Runs:** Run with inputs… from a run row or a run opens Run workflow on its workflow and branch; Copy link; Run workflow is offered only when the token may push. Workflow lists are read once per five minutes.
- **Agents:** **CI/CD: project for investigations of repositories without a BB project** lets Ask agent, Send and failure notifications work for copies outside BB projects (the thread starts in that project's default environment). **CI/CD: model for failure investigations** picks the model of new investigation threads. **Ask agent with another model…** opens the composer with the prompt. Send to threads takes a message (a default one for a failed run) and an Include log excerpts switch, and remembers the last recipients.
- **CLI:** `bb git-dashboard ci list|show|workflows|run|rerun|cancel` on the thread's working copy. Reads need Read access; writes need Stage and commit and the owner's approval in the thread. The git-dashboard skill describes it.
- **Rate limits:** a pull request or issue page refused by the forge's rate limit counts down the seconds the forge named and reads again by itself, with Try now.

## 0.7.1 — 2026-11-27

- A pull request page needs only the pull request itself: on GitLab, Gitea and Azure DevOps its discussions, reviews, approvals, commits, statuses and your own user are read on their own, and one that fails leaves the page open with a line saying what is missing and why (live check on gitlab.com, where one such read answered 401 and took the whole merge request page down).

## 0.7.0 — 2026-11-27

- **Pull request page** for GitHub, GitLab, Gitea and Azure DevOps, opened from My PRs (click or Enter; ↗ still opens the forge; [ and ] step through the list): header with state, branches, size, blockers, reviewers and labels; Overview with the description and discussion; Checks with what failed; Files with the patch, line threads under their lines and Wrap long lines; Commits; Comments with every review thread.
- Writes, each previewed and confirmed, refused when the head moved since the preview and offered only where the forge can: comment; reply and resolve or unresolve a thread; comment on a line or a Shift-selected range (GitLab and Gitea anchor a range on its last line); a review as comment, approve or request changes with pending line comments; request a reviewer; rename and edit the description; ready for review or draft; close or reopen; merge, squash or rebase by the forge's methods. Not offered: request-changes reviews on GitLab (its API has none); line comments, patches and the draft state on Azure DevOps (its API returns no line diff and does not change the draft state); rebase-merge on GitLab.
- **Fix with agent** on a review thread or a failed check, or **Fix all with agent**: the prompt goes to the newest thread on the pull request's branch in a project whose remote is the repository, on any forge, else a new thread starts there.
- Safety of writes: a preview is checked against the head the page showed (line numbers come from that diff); pull request and issue previews cannot be confirmed through each other; a review GitHub would refuse (changes without a reason, an empty comment review) or one blocked by your pending GitHub review is refused at the preview; a review sent as several requests that stops halfway is reported as partly sent (OUTCOME_PARTIAL) instead of inviting a duplicate.
- Agents get forge text fenced (title, check summary, comments) or flattened (paths, branches, names), with a note that fenced text is data. A fork's pull request never borrows a base-repository thread on a same-named branch; a new thread starts in a managed worktree from the pull request's head branch rather than in the project's own checkout.
- Reads are retried up to twice after a rate limit or a 5xx, as the forge asks when that is a few seconds (live check on gitlab.com); a lasting limit reads PROVIDER_RATE_LIMITED. An issue whose comments cannot be read still opens.
- **Issues** open from the Issues section of GitHub, GitLab and Gitea repositories, with comments, close or reopen, and **New issue**.
- Pull request detail, files, patch rows, review rules and agent prompts are ported from bb-github-pr-dashboard (MIT) with their tests.

## 0.6.0 — 2026-11-27

- **My PRs**: one page for every connected GitHub, GitLab, Gitea and Azure DevOps account, with Open, Review requested, Reviewed, Assigned, Merged and Closed tabs and their counts (a tab total only when every account can count it). Rows are grouped by account and repository, newest first, and lead with what blocks each pull request: draft, stacked on another one, merge conflicts, failing CI with the number of checks, CI running, changes requested, unresolved comments, awaiting review, and each forge's own reasons (GitLab's "Needs rebase", Azure's "Waiting for author"); a stripe shows the worst one. Reviewed marks a review the author pushed past. Search by every word, fold or hide a repository per tab, j/k and Enter, / to search. An account that fails shows its error while the others load. List, blocker, check, stack, search and watcher logic is ported from bb-github-pr-dashboard (MIT).
- Per forge: GitHub reads GraphQL search (GitHub Enterprise at /api/graphql); GitLab its own scopes, with Reviewed meaning merge requests you review and approved (GitLab has no reviewed-by filter) and blockers from the detailed merge status; Gitea the cross-repository search, adding branches, conflicts, size and head status for open tabs; Azure the projects of the organization (the first 30), split by your vote, with no Assigned tab and no CI state (build policies are not read; the tab says so), and a total only when no page was full.
- Alerts: a background check, every 5 minutes by default and not more often than every 2, alerts when CI starts failing on one of your open pull requests (GitHub, GitLab, Gitea) or someone comments or reviews (GitHub); the first check of an account only records where things stand. Alerts appear as toasts, in a New since you last looked list and as a count on **Мои PR**, and go out through Push notifications when it is installed. Settings choose what alerts and how.
- GitLab CI on gitlab.com (live check): the job trace drops the runner's stream prefixes (01O, 00O, 01E+), so the error is found again, including an ERROR line without a colon; a job of a stage the pipeline has not reached yet reads Waiting for an earlier stage, not Queued.
- Links from forges are kept only over https on the account's own server, for GitHub too; a slower answer for a tab left behind no longer replaces the current one; toasts close on their own or with ×.
- The connections list names GitLab accounts.

## 0.5.0 — 2026-11-27

- **GitLab** (gitlab.com and self-managed, including a non-standard port): connect an account with a personal access token; the wizard offers GitLab self-managed for other servers. Member projects in the catalog, nested groups included.
- GitLab merge requests: list, details with the diff, discussion without system notes and the head pipeline; create, comment, request a reviewer (a server that keeps one reviewer reports it), reopen, and merge pinned to the reviewed head. A server older than GitLab 15.7 shows the diff as unsupported. A merge request from a fork is marked as such.
- GitLab CI/CD in the Actions tab: pipelines with All, Active and Failed filters; jobs named by stage; the job trace while the job runs, opened at the job's own `ERROR:` line rather than the runner's closing "Job failed" line, with section markers and colours removed; Run pipeline with the variables `.gitlab-ci.yml` describes (`description` and `options`, after an optional `spec:` header); retry failed jobs and cancel, each after confirmation; GitLab has no re-run of all jobs, and the tab says so instead of starting a new pipeline on another commit. A pipeline stopped at a manual job is shown as stopped, not queued. A failed job states GitLab's failure reason; large pipelines and variable lists are read page by page. A CI configuration kept in another project gives no form; the pipeline still runs with its defaults.
- GitLab issues with labels, and CI/CD variables by name, type, protection, masking and environment. Variable values are never read out; without the Maintainer role the tab says so.
- The test stand serves one run; reusing a stand is refused, as its tokens stay bound to the previous run's servers.

## 0.4.0 — 2026-11-27

- **History** tab: the commit graph over all branches, tags and remotes with labels for HEAD, branches and tags; uncommitted changes on top; a commit's files and patches (merges against their first parent); older commits on demand; refreshes when refs or the working tree change. Git runs read-only on the copy's own host. The lane layout and Git output parsing come from plugins/git-history (MIT).
- CI logs open at the meaningful error rather than the runner's closing "Process completed with exit code" line, and a failed GitHub job shows its annotations with file and line; agents get them too.
- The Active filter also catches a run that has just started before GitHub's filtered list shows it, and a queued run says how long it has waited ("Queued for N min"), for example a re-run GitHub keeps in its queue.

## 0.3.0 — 2026-11-27

- **CI/CD** in the repository's Actions tab for GitHub Actions, Gitea Actions and Azure Pipelines: runs with All, Active and Failed filters; a run with its jobs and steps; the job log opened at the error line (polled while Gitea and Azure stream it; GitHub publishes it when the job ends); re-run failed or all jobs and cancel through a confirmation; Run workflow with the inputs its `workflow_dispatch` declares (Azure runs with its defaults); Ask agent opens one investigation thread per run attempt on the working copy; Send to threads and failure notifications deliver the error excerpt as fenced, untrusted text. A job that never started shows the forge's own explanation. Operations an older Gitea lacks are reported as unsupported.
- A server with a configured account is recognised as that account's forge without probing.
- The panel header reads **Makosh Git**.
- CI hand-off safety: runs go only to threads of the working copy's own project; every forge-supplied name, branch, link and log line reaches an agent inside one fenced, size-bounded untrusted block; forge links are kept only over https on the forge's own origin; a confirmed write is refused if the copy was linked to another repository after its preview; failure notifications are remembered only once delivered, and a retried Azure build that fails again is a new failure.
- The projects scan arranges repositories as a tree: a repository inside another project's folder is listed under that project instead of as a top-level project. The preview counts top-level and nested projects separately and returns the tree.
- Fixed (present since 0.1.0): staging through the plugin copied the Git index with a fresh timestamp. A same-size edit made in the same second as the last index write then looked unchanged: staging that file as a hunk failed with `INVALID_PATH`, and staging any other file wrote an index in which the edit stayed hidden from `git status`, `git diff` and `git commit -a` until the file changed again. Index copies now keep their modification time.

## 0.2.0 — 2026-11-27

- Display name is now **Makosh Git**. Plugin id, CLI and agent tool names are unchanged.
- Working copies detect their forge from `origin`: SSH aliases through `ssh -G` (host name only), well-known forges by name, other servers through a cached, credential-free version probe.
- The account is picked automatically (GitHub: owner, organization member, then visibility; other forges: by server) and the repository is linked; an ambiguous choice is asked in the repository panel.
- SSH and HTTPS remotes of one repository now match for CI/CD, issues and variables.
- GitLab is recognised as a forge kind (a server named `gitlab.*` that does not answer is shown as GitLab, unreachable); its API arrives in a later release.
- **Projects folder** and exclusion settings with a preview of the projects found and the folders skipped.
- Accounts saved by 0.1.0, their Vault references and repository links are read unchanged.

## 0.1.0

- First release.
