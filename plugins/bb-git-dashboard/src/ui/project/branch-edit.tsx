import { useState } from "react";
import type { GitAction, GitResult } from "../../core/git.ts";
import type { BranchRow } from "../../core/merge/branches.ts";
import { ConfirmDialog } from "../ci/confirm-dialog.tsx";
import { useT } from "../i18n/use-t.tsx";

type RunGit = (action: GitAction) => Promise<GitResult>;
const validName = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;

/** Git answers a branch held by another worktree with a marker, not an error: the dialog says it. */
function held(result: GitResult, say: (path: string) => string) {
  if (result.text === "BRANCH_OCCUPIED") throw new Error(say(result.worktrees?.[0]?.path ?? ""));
}

/** Renames a local branch; the remote branch of the old name stays as it is. */
export function RenameBranch({row, run, onDone, onClose}: {row: BranchRow; run: RunGit; onDone(result: GitResult): void; onClose(): void}) {
  const t = useT();
  const [name, setName] = useState(row.name);
  const next = name.trim();
  return <ConfirmDialog title={t("br.rename-title", {name: row.name})} lines={[t("br.rename-line", {name: row.name, to: next || "…"}), t("br.rename-remote")]}
    disabled={!validName.test(next) || next === row.name}
    onConfirm={async () => {
      const result = await run({kind: "branchRename", branch: row.name, to: next, expected: row.target});
      held(result, path => t("pg.branch-occupied", {path}));
      onDone(result);
    }} onClose={() => onClose()}>
    <label>{t("br.rename-to")}<input className="g-inp" value={name} autoFocus onChange={event => setName(event.target.value)}/></label>
    {next !== row.name && next !== "" && !validName.test(next) && <p className="g-bad" role="alert">{t("br.unnamed")}</p>}
  </ConfirmDialog>;
}

/** Deletes a local branch: with -d unless force is ticked; the confirmation names what the delete costs. */
export function DeleteBranch({row, run, onDone, onClose}: {row: BranchRow; run: RunGit; onDone(result: GitResult): void; onClose(): void}) {
  const t = useT();
  const [force, setForce] = useState(false);
  return <ConfirmDialog title={t("br.delete-title", {name: row.name})}
    lines={[t("br.delete-line", {name: row.name, tip: row.target.slice(0, 12)}), t(force ? "br.delete-force-effect" : "br.delete-safe")]}
    onConfirm={async () => {
      const result = await run({kind: "branchDelete", branch: row.name, expected: row.target, force});
      held(result, path => t("pg.branch-occupied", {path}));
      onDone(result);
    }} onClose={() => onClose()}>
    <label className="git-dialog-check"><input type="checkbox" checked={force} onChange={event => setForce(event.target.checked)}/>{t("br.delete-force")}</label>
  </ConfirmDialog>;
}

type Cleanup = NonNullable<GitResult["cleanup"]>;

/**
 * Previews the branches a cleanup would delete, each with why and a check box (a branch gone on the remote that is merged
 * nowhere here starts unchecked), the branches kept out with their reasons, and deletes the chosen ones by their tips.
 */
export function CleanupBranches({cleanup, run, onDone, onClose}: {cleanup: Cleanup; run: RunGit; onDone(result: GitResult): void; onClose(): void}) {
  const t = useT();
  const [chosen, setChosen] = useState(() => new Set(cleanup.candidates.filter(row => !row.unmerged).map(row => row.branch)));
  const toggle = (name: string) => setChosen(previous => { const next = new Set(previous); if (!next.delete(name)) next.add(name); return next; });
  return <ConfirmDialog title={t("br.cleanup-title")} lines={[t("br.cleanup-line", {n: chosen.size}), t("br.cleanup-remote")]} disabled={chosen.size === 0}
    onConfirm={async () => {
      onDone(await run({kind: "branchCleanupDelete", branches: cleanup.candidates.filter(row => chosen.has(row.branch)).map(row => ({branch: row.branch, expected: row.tip}))}));
    }} onClose={() => onClose()}>
    <ul className="git-cleanup-list">{cleanup.candidates.map(row => <li key={row.branch}>
      <label className="git-dialog-check"><input type="checkbox" checked={chosen.has(row.branch)} onChange={() => toggle(row.branch)}/>
        <span className="g-branch">{row.branch}</span> <span className="g-muted">{row.reason === "merged" ? t("br.cleanup-merged", {base: cleanup.base ?? ""}) : t("br.cleanup-gone")}</span>
        {row.unmerged && <span className="g-warn"> · {t("br.cleanup-unmerged")}</span>}</label></li>)}</ul>
    {cleanup.skipped.length > 0 && <details><summary className="g-muted">{t("br.cleanup-kept", {n: cleanup.skipped.length})}</summary>
      <ul>{cleanup.skipped.map(row => <li key={row.branch}><span className="g-branch">{row.branch}</span> <span className="g-muted">{t(("br.kept." + row.reason) as "br.kept.current")}</span></li>)}</ul></details>}
  </ConfirmDialog>;
}
