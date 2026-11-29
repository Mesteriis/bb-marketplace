# Isolated BB stand

Browser acceptance runs on a throwaway BB instance with its own `HOME`, data directory and ports, never on the
maintainer's BB. Same approach as GitWand's stand (`gitwand/v0.2.0`) and `plugins/chertog/docs/e2e-stand.md`.

Needs `git`, `node`, `npm`, `curl`, access to `registry.npmjs.org`, BB at
`/Applications/dev/bb.app` (or `BB_APP=<bb-app package>`) and `chrome-headless-shell` in
`~/Library/Caches/ms-playwright` (or `CHROME=<path>`). Chromium does not start inside agent sandboxes: run
`run.sh` outside them. `SCAFFOLDS_REPO` must name a clone of the templates repository: the stand-in GitHub serves its
HEAD as `stand/templates`, and New project reads its templates from there.

```sh
S=$(docs/e2e-stand/prepare.sh "$PWD") && docs/e2e-stand/run.sh "$S" "$PWD/docs/e2e-stand/smoke.mjs" "$PWD/docs/e2e-stand/ci.mjs" "$PWD/docs/e2e-stand/code-review.mjs" "$PWD/docs/e2e-stand/code-review-runs.mjs" "$PWD/docs/e2e-stand/code-review-more.mjs" "$PWD/docs/e2e-stand/history.mjs" "$PWD/docs/e2e-stand/gitlab.mjs" "$PWD/docs/e2e-stand/inbox.mjs" "$PWD/docs/e2e-stand/review.mjs" "$PWD/docs/e2e-stand/code-review-drafts.mjs" "$PWD/docs/e2e-stand/scaffolds.mjs" "$PWD/docs/e2e-stand/scaffolds-github.mjs" "$PWD/docs/e2e-stand/ci-templates.mjs"
```

- `prepare.sh` copies this package into a new `$TMPDIR/git-dashboard-stand.*`, runs `npm ci` and
  `bb plugin build` with the stand `HOME`, and installs `playwright-core` into `$S/tools`.
- A prepared stand serves one run: `run.sh` picks new ports, and tokens saved by an earlier run stay bound to
  the old servers, so it refuses a used stand.
- `run.sh` starts `fake-forge.mjs` — an HTTPS stand-in for a Gitea server with its own throwaway certificate,
  trusted by the instance through `NODE_EXTRA_CA_CERTS` — then the instance; installs the plugin; configures a
  Gitea account for the stand-in; creates the project `stand-alpha` (origin `git@github.com:stand-owner/alpha.git`)
  with a small graph — a merged feature branch, an annotated tag, a side branch and an uncommitted edit — and
  `stand-beta` (origin on the stand-in); runs each probe, stops the instance and checks that the
  server no longer answers. It exits 0 only with `STAND PASS`; each probe passes only if its last line is
  `PASS`. Logs and screenshots are in `$S/out`.
- `smoke.mjs` — the Git panel attaches the copy and the repository panel shows the forge detected from the SSH
  origin, with no account connected; no horizontal overflow at 768 px; no page errors.
- `ci.mjs` — `stand-beta` connects to the stand-in automatically; runs and the Failed filter; the failed job's
  log opens at its error line, scrolling only the log; re-run failed jobs and a manual run with inputs go through
  the confirmation dialog and reach the stand-in exactly once (`$S/forge/writes.log`); Ask agent opens a thread;
  layout at 768 px.

- `scaffolds.mjs` — New project in the Catalog: the templates repository's Python service with free text, GitHub Actions
  CI and an author; a name that is no folder name refused in the form; the preview before anything is written; the
  folder in the projects folder with its files in `src/api/`, git on main and one commit by the author, its common files
  byte for byte those of the repository's `common/files`, listed in the catalog; the same name again refused.
- `scaffolds-github.mjs` — after `scaffolds.mjs`: the stand-in GitHub (`fake-github.mjs`: api.github.com and
  codeload.github.com behind a proxy BB is pointed at with `NODE_USE_ENV_PROXY`, other hosts passed through). The
  form shows `stand/templates@<sha>`; Refresh asks with the ETag; a new head is read on Refresh; a preview made on the
  old revision is not created; a broken archive, no network and GitHub's limit keep the revision and say why; no
  request carries a token and the templates were read from those two hosts only.
- `panel.mjs` — after `ci.mjs`, last: the thread header's Review opens the one Git tab on its Review; back gives the
  summary; CI's Log, History and Changes open their screens in the panel and fit it; the panel's width as BB gives it and
  no sideways scroll at 420, 520 and 640 px; a new file chosen in the summary shown in Code as a numbered diff and counted
  in History; the copy's place naming none of the stand's machine ids (`bb machine list`); a copy pinned from its page
  and a pull request pinned from its page's ⋯ (twice: one tab), each with Unpin — in light, dark and Russian. It leaves
  an uncommitted file in stand-beta while it runs and removes it at the end.
- `account-write.mjs` — last, after `panel.mjs`: makes the bare stand/beta.git the Gitea stand-in serves over Git from
  then on, and a branch in stand-beta; Push on the copy's head opens the account's preview (account, repository, branch,
  commit, the machine by name), and Confirm without the credential in the stand's helper fails with only Close left;
  with the credential, a new preview pushes once; Fetch through the account brings origin's branches; Create pull
  request previews head, base and title and asks the stand-in once; stand-alpha, not linked, is told to link it and
  writes nothing; Connections lists the writes; the preview in dark, cancelled. It switches stand-beta back at the end.
- `scaffolds-python.mjs` — after `scaffolds.mjs`: New project offers django-uv; on Poetry with Celery and GitLab CI its files
  and pyproject are shown, the preview comes before anything is written, and the folder gets an executable `manage.py`,
  Poetry's `.gitlab-ci.yml` and one commit by the author; python-service-uv's aiogram bot is made the same way; in
  Russian the templates' titles and parameters come from their Russian labels; shots light, dark and Russian.
- `scaffolds-format2.mjs` — with `SCAFFOLDS_REPO` holding a template of format 2 `zz-format2-demo` (a web module under
  `frontend`, `apiClient` that requires it, the constant `apiPort`, the computed flag `web`): turning the web frontend off
  hides the API client's checkbox and takes the module's files and its ignore line away; on again, the checkbox is back as
  it was; the server's preview counts the files the form shows, and nothing is written; the source chip beside the
  template picker stays inside the form's column at 1440, 1180 and 900 px; light, dark and Russian.
- `catalog-shots.mjs` — after `catalog.mjs` and `scaffolds.mjs`: the Catalog's two tables (the branch read on opening),
  the clone dialog (closed, nothing cloned), New project, Connections with Check of the Gitea account, the connection
  wizard's first and last step (the check only reads; nothing is saved) and the plugin's settings section, where the
  overview's view is switched and put back — each in light, dark and Russian.

- `ci-templates.mjs` — after `ci.mjs`, last, as it commits to `stand-beta`: commits a pnpm Node project to `stand-beta`; Templates reads the stack at HEAD and
  offers Node.js · Gitea Actions first; a value that does not fit is refused before anything is sent; the file and
  pull request are previewed, then reach the stand-in once each (the file in a new branch from main, then the pull
  request); layout at 768 px.

- `code-review.mjs` — line review of `stand-beta`'s uncommitted change: a line comment with a severity, Send to agent
  into the thread Ask agent opened (queued behind its first turn while the stand's provider retries), the answer through
  `bb git-dashboard review` from that thread once the turn the send starts has begun, shown Answered.

- `code-review-runs.mjs` — after `code-review.mjs`: the AI review dialog and BB's picker, a review run started with
  a focus, its thread commenting through `bb git-dashboard review comment` (a line off the diff is refused with the
  lines shown), Close taking its rights, Explain on a file, Fix in a new thread offered.

- `code-review-more.mjs` — line review on `stand-gamma` (attached here): a clean branch opens on its commits; the picked
  view and Side by side survive a reload; an edit on disk shows without Reload (the host's watch); 30 untracked files
  read in batches; a large change starts folded; Find, Go to, next comment; Viewed, `.diffityignore`, Open; an unsent
  comment and a fold survive a reload; Markdown; Revert; Any file; Clear review; the Reviews page and its badge.

- `code-review-drafts.mjs` — after `review.mjs`: Fix with agent on the Gitea pull request's review thread, the agent
  thread's answer through `bb git-dashboard review reply` kept as a draft, edited on the pull request's page, then
  posted through the confirmation dialog to Gitea once.

- `gitlab.mjs` — `stand-gamma` has its origin on `fake-gitlab.mjs`, a self-managed GitLab stand-in on the same
  host name as the Gitea one, told apart by port: automatic connection; pipelines with the Active and Failed
  filters; jobs named by stage; the trace opens at the job's own `ERROR:` line, not the runner's closing one, with
  section markers and colours removed; retry and Run pipeline with a variable go through the confirmation dialog
  and reach the stand-in once (`$S/forge/gitlab-writes.log`); issues; variables listed without values.

- `inbox.mjs` — My PRs over the Gitea and GitLab stand-ins: tab counts over both accounts, blockers and their stripe, a
  stack, search, j/k, hiding a repository, Review requested and Merged; then the watcher (2-minute round on the
  stand) alerts when a merge request's pipeline starts failing: toast, New since you last looked, the count on
  **Мои PR**, Mark as seen. It waits up to four minutes for the alert.

- `review.mjs` — pull request and issue pages: a Gitea pull request opened from My PRs with its conflict, review,
  discussion and failing check, its review thread under its line, a line comment and a comment; a GitLab merge
  request's thread resolved, an approval of another author's merge request pinned to the head, no request-changes
  review, a draft made ready; a GitLab issue's comment and a new issue — each through the confirmation dialog and once
  in the stand-ins' write logs.

- `history.mjs` — the History tab of `stand-alpha`: commit count over all branches, the merge with its branch and
  tag labels, more than one lane, the uncommitted change on top with its patch, a commit's files and patch,
  spacing and layout at 768 px.

No request leaves the machine.
