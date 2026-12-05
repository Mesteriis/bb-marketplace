import { useEffect, useState } from "react";
import type { GitResult } from "../../core/git.ts";
import { pickAvailability } from "../../core/pick-availability.ts";
import type { CommitDetails } from "../../core/history/model.ts";
import { ConfirmDialog } from "../ci/confirm-dialog.tsx";
import { useT } from "../i18n/use-t.tsx";
import type { HistoryApi } from "./history-api.ts";

/**
 * Confirms a cherry-pick or revert of the chosen commit: onto which branch, as a commit or only staged, and for a merge
 * commit against which parent. The head the owner sees goes with the request, so a branch that moved is refused.
 */
export function PickDialog({api, copyId, details, kind, onDone, onClose}: {api: HistoryApi; copyId: string; details: CommitDetails; kind: "cherryPick" | "revert";
  onDone(result: GitResult, noCommit: boolean): void; onClose(): void}) {
  const t = useT();
  const [state, setState] = useState<GitResult | null>(null);
  const [noCommit, setNoCommit] = useState(false);
  const [mainline, setMainline] = useState(1);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api.git!(copyId, {kind: "sequence"}).then(value => { if (active) setState(value); }, cause => { if (active) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { active = false; };
  }, [api, copyId]);
  const merge = details.parents.length > 1;
  const can = pickAvailability(state);
  // A dirty tracked tree takes no commit: the change can still be staged.
  const staged = noCommit || !can.commit;
  const blocked = can.reason && can.reason !== "unread" ? t(("hs.blocked." + can.reason) as "hs.blocked.dirty") : null;
  const branch = state?.branch ?? "HEAD";
  const subject = details.subject;
  return <ConfirmDialog title={t(kind === "cherryPick" ? "hs.pick-title" : "hs.revert-title", {hash: details.hash.slice(0, 7)})}
    lines={[t(kind === "cherryPick" ? "hs.pick-onto" : "hs.revert-onto", {subject, branch}),
      t(staged ? "hs.no-commit-effect" : "hs.commit-effect"), t("hs.pick-conflicts")]}
    disabled={!state?.head || !can.stage}
    onConfirm={async () => {
      const result = await api.git!(copyId, {kind, commit: details.hash, expected: state!.head!, noCommit: staged, ...(merge ? {mainline} : {})});
      onDone(result, staged);
    }}
    onClose={() => onClose()}>
    {error && <p className="g-bad" role="alert">{error}</p>}
    {blocked && <p className={can.stage ? "g-warn" : "g-bad"} role="note">{blocked}</p>}
    {merge && <label>{t("hs.mainline")}<select className="g-inp" value={mainline} onChange={event => setMainline(Number(event.target.value))}>
      {details.parents.map((parent, index) => <option key={parent} value={index + 1}>{t("hs.mainline-option", {n: index + 1, hash: parent.slice(0, 7)})}</option>)}</select></label>}
    <label className="git-dialog-check"><input type="checkbox" checked={staged} disabled={!can.commit} onChange={event => setNoCommit(event.target.checked)}/>{t("hs.no-commit")}</label>
  </ConfirmDialog>;
}
