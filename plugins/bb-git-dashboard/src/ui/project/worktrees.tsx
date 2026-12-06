import { useEffect, useState } from "react";
import type { GitAction, GitResult } from "../../core/git.ts";
import { homeRelative } from "../../core/short-path.ts";
import type { Copy } from "../../core/workspace.ts";
import { useT } from "../i18n/use-t.tsx";
import { Dialog } from "../system/dialog.tsx";
import type { SetupApi } from "../worktree-setup/setup-api.ts";
import { PrepareDialog, SetupDialog, SetupResult, SetupSummary } from "../worktree-setup/setup-view.tsx";
import { setupIsEmpty, type SetupConfig, type SetupReport } from "../../core/worktree-setup/model.ts";

type Tree = NonNullable<GitResult["worktrees"]>[number];

/** The repository's worktrees as a table: which is the main copy, its branch, state, machine and path, and Open. */
export function Worktrees({copy, host, trees, state, pending, act, attach, onError, creating, onCreating, setup, outcome, onOutcome}: {copy: Copy; host: string; trees: Tree[];
  /** The owner's setup of new worktrees; without it the interface offers none. */
  setup?: SetupApi; outcome?: {report: SetupReport | null; skipped: GitResult["setupSkipped"] | null} | null; onOutcome?(value: null): void;
  state: GitResult; pending: boolean; act(action: GitAction): Promise<boolean>; attach?(root: string): Promise<void>; onError(cause: unknown): void;
  creating: boolean; onCreating(open: boolean): void}) {
  const t = useT();
  const files = state.files?.length ?? 0;
  const [editing, setEditing] = useState(false);
  const [preparing, setPreparing] = useState<Tree | null>(null);
  return <div className="git-worktrees">
    <table className="g-table two" aria-label={t("pg.view.worktrees")}>
      <thead><tr><th>{t("wt.col.tree")}</th><th>{t("wt.col.branch")}</th><th>{t("wt.col.state")}</th><th>{t("wt.col.place")}</th><th><span className="g-sr">{t("br.col.actions")}</span></th></tr></thead>
      <tbody>{trees.map((tree, index) => {
        const here = tree.path === copy.root;
        return <tr key={tree.path} aria-current={here || undefined}>
          <td><strong>{tree.path.split(/[\\/]/).pop()}</strong><div className="g-muted">{index === 0 ? t("wt.main") : t("wt.linked")}{here ? " · " + t("wt.this") : ""}</div></td>
          <td>{tree.branch ? <span className="g-branch">{tree.branch}</span> : <span className="g-muted">{t("pg.detached")}</span>}</td>
          <td>{here ? [files ? t("wt.files", {n: files}) : t("wt.clean"), state.ahead ? "↑" + state.ahead : "", state.behind ? "↓" + state.behind : ""].filter(Boolean).join(" · ") : "—"}</td>
          <td><div>{host}</div><div className="g-mono g-muted" title={tree.path}>{homeRelative(tree.path)}</div></td>
          <td className="git-branches-actions">{here ? <span className="g-chip line">{t("wt.opened")}</span>
            : <>{attach && <button type="button" className="g-btn sm" disabled={pending} onClick={() => attach(tree.path).catch(onError)}>{t("wt.open")}</button>}
              {setup && index > 0 && <button type="button" className="g-btn sm" disabled={pending} onClick={() => setPreparing(tree)}>{t("wt.setup-prepare")}</button>}</>}</td>
        </tr>;
      })}</tbody>
    </table>
    <p className="g-muted git-branches-note">{t("wt.note")}</p>
    {setup && <p><button type="button" className="g-btn sm" onClick={() => setEditing(true)}>{t("wt.setup")}</button></p>}
    {setup && editing && <SetupDialog copyId={copy.id} api={setup} onClose={() => setEditing(false)}/>}
    {setup && preparing && <PrepareDialog copyId={copy.id} source={copy.root} target={preparing.path} branch={preparing.branch ?? preparing.head?.slice(0, 12) ?? "HEAD"} api={setup} onClose={() => setPreparing(null)}/>}
    {outcome && <SetupResult report={outcome.report} skipped={outcome.skipped} onClose={() => onOutcome?.(null)}/>}
    {creating && <CreateWorktree copy={copy} base={state.head ?? null} act={act} setup={setup} baseName={state.branch ?? state.head?.slice(0, 12) ?? "HEAD"} onClose={() => onCreating(false)}/>}
  </div>;
}

/** A worktree on a new branch from the copy's current commit (`base`), in a folder that does not exist yet. */
function CreateWorktree({copy, base, baseName, act, setup, onClose}: {copy: Copy; base: string | null; baseName: string; act(action: GitAction): Promise<boolean>; setup?: SetupApi; onClose(): void}) {
  const t = useT();
  const [branch, setBranch] = useState("");
  const [destination, setDestination] = useState("");
  const [busy, setBusy] = useState(false);
  // The owner's setup, shown before anything is made: it runs only for the version of it the owner saw (its hash) and ticked.
  const [prepared, setPrepared] = useState<{setup: SetupConfig; hash: string; acknowledged: boolean} | null>(null);
  const [ticked, setTicked] = useState(false);
  useEffect(() => {
    let active = true;
    setup?.get(copy.id).then(value => { if (active) setPrepared(value); }, () => undefined);
    return () => { active = false; };
  }, [setup, copy.id]);
  const planned = prepared && prepared.setup.enabled && !setupIsEmpty(prepared.setup) ? prepared : null;
  // A sibling of the copy named after the branch, until a folder is typed.
  const parent = copy.root.replace(/[\\/][^\\/]+$/, "");
  const suggested = branch.trim() ? parent + "/" + (copy.root.split(/[\\/]/).pop() ?? "copy") + "-" + branch.trim().replace(/[^A-Za-z0-9._-]+/g, "-") : "";
  const target = destination.trim() || suggested;
  const create = async () => {
    setBusy(true);
    const made = await act({kind: "worktree", branch: branch.trim(), destination: target, ...(base ? {base} : {}), ...(planned && (planned.acknowledged || ticked) ? {setupHash: planned.hash} : {})});
    setBusy(false);
    if (made) onClose();
  };
  return <Dialog title={t("wt.create-title")} busy={busy} onClose={onClose} actions={<>
    <button type="button" className="g-btn" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
    <button type="button" className="g-btn pri" disabled={busy || !branch.trim() || !target || (planned !== null && !planned.acknowledged && !ticked)} onClick={() => void create()}>{t("wt.create")}</button>
  </>}>
    {planned && <SetupSummary setup={planned.setup} base={baseName} source={copy.root} confirmed={planned.acknowledged ? null : ticked} onConfirmed={setTicked}/>}
    <label>{t("wt.branch")}<input className="g-inp" value={branch} autoFocus onChange={event => setBranch(event.target.value)}/></label>
    <label>{t("wt.destination")}<input className="g-inp g-mono" value={destination} placeholder={suggested} onChange={event => setDestination(event.target.value)}/></label>
  </Dialog>;
}
