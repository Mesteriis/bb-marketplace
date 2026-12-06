import { useEffect, useState } from "react";
import type { GitResult } from "../../core/git.ts";
import { resetVerdict, type ResetPreview } from "../../core/reset-preview.ts";
import type { CommitDetails } from "../../core/history/model.ts";
import { ConfirmDialog } from "../ci/confirm-dialog.tsx";
import { useT } from "../i18n/use-t.tsx";
import { message, type HistoryApi } from "./history-api.ts";

type Mode = ResetPreview["mode"];
const modes: Mode[] = ["soft", "mixed", "hard", "keep"];

/** A short list of paths with the count of the rest; the paths are shown as text, never as markup. */
function Paths({list, tone}: {list: {paths: string[]; omitted: number}; tone: string}) {
  const t = useT();
  return <ul className={"git-reset-paths " + tone}>{list.paths.map(path => <li key={path} className="g-mono"><bdi>{path}</bdi></li>)}
    {list.omitted > 0 && <li className="g-muted">{t("rs.more", {n: list.omitted})}</li>}</ul>;
}

/**
 * Resets the current branch to the chosen commit. The mode is chosen first; what it would do is read (written to nothing)
 * and shown: the commits that leave, those the upstream already has, the files whose local changes go. The head that was
 * shown goes with the request, and a hard or keep reset also the working copy as it was previewed.
 */
export function ResetDialog({api, copyId, details, onDone, onClose}: {api: HistoryApi; copyId: string; details: CommitDetails;
  onDone(result: GitResult, from: string, to: string): void; onClose(): void}) {
  const t = useT();
  const [mode, setMode] = useState<Mode>("mixed");
  const [preview, setPreview] = useState<ResetPreview | null>(null);
  const [error, setError] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  useEffect(() => {
    let active = true;
    setPreview(null); setError(""); setAcknowledged(false);
    api.git!(copyId, {kind: "resetPreview", target: details.hash, mode}).then(value => { if (active) setPreview(value.resetPreview ?? null); },
      cause => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [api, copyId, details.hash, mode]);
  const verdict = preview ? resetVerdict(preview) : null;
  const lines = [t(("rs.effect." + mode) as "rs.effect.soft"), t("rs.back", {hash: (preview?.head ?? "").slice(0, 7)})];
  return <ConfirmDialog title={t("rs.title", {branch: preview?.branch ?? "HEAD", hash: details.hash.slice(0, 7)})}
    lines={preview ? lines : [t(("rs.effect." + mode) as "rs.effect.soft")]}
    disabled={!preview || !verdict?.confirmable || (verdict.needsAcknowledge && !acknowledged)}
    onConfirm={async () => {
      const result = await api.git!(copyId, {kind: "reset", target: preview!.target, mode, expected: preview!.head,
        ...(mode === "hard" || mode === "keep" ? {state: preview!.state} : {})});
      onDone(result, preview!.head, preview!.target);
    }}
    onClose={() => onClose()}>
    <p className="g-muted">{t("rs.target", {subject: details.subject})}</p>
    <fieldset className="git-reset-modes"><legend>{t("rs.mode")}</legend>
      {modes.map(name => <label key={name} className="git-dialog-check"><input type="radio" name="git-reset-mode" checked={mode === name} onChange={() => setMode(name)}/>{t(("rs.mode." + name) as "rs.mode.soft")}</label>)}
    </fieldset>
    {error && <p className="g-bad" role="alert">{error}</p>}
    {!preview && !error && <p className="g-muted" role="status">{t("rs.reading")}</p>}
    {preview && verdict && <div className="git-reset-preview" role="group" aria-label={t("rs.title", {branch: preview.branch ?? "HEAD", hash: details.hash.slice(0, 7)})}>
      {preview.dropped.count > 0 ? <>
        <p>{t("rs.drops", {n: preview.dropped.count})}</p>
        <ul className="git-reset-commits">{preview.dropped.commits.map(commit => <li key={commit.hash}><span className="g-mono g-muted">{commit.hash.slice(0, 7)}</span> {commit.subject}</li>)}
          {preview.dropped.count > preview.dropped.commits.length && <li className="g-muted">{t("rs.more", {n: preview.dropped.count - preview.dropped.commits.length})}</li>}</ul>
      </> : <p className="g-muted">{t("rs.drops-none")}</p>}
      {preview.gained > 0 && <p>{t("rs.gains", {n: preview.gained})}</p>}
      {verdict.refusal === "nothing-to-do" && <p className="g-muted" role="note">{t("rs.nothing")}</p>}
      {verdict.warnings.includes("published") && <p className="g-warn" role="note">{t("rs.published", {n: preview.published, upstream: preview.upstream ?? ""})}</p>}
      {verdict.warnings.includes("protected") && <p className="g-warn" role="note">{t("rs.protected", {branch: preview.branch ?? ""})}</p>}
      {verdict.warnings.includes("detached") && <p className="g-muted" role="note">{t("rs.detached")}</p>}
      {verdict.warnings.includes("lost-files") && <><p className="g-bad" role="note">{t("rs.lost")}</p><Paths list={preview.affected} tone="g-bad"/></>}
      {(preview.hidden?.paths.length ?? 0) > 0 && <><p className="g-warn" role="note">{t("rs.hidden")}</p><Paths list={preview.hidden!} tone="g-warn"/></>}
      {verdict.warnings.includes("blocked-files") && <><p className="g-bad" role="note">{t("rs.blocked")}</p><Paths list={preview.blocked ?? preview.affected} tone="g-bad"/></>}
      {verdict.warnings.includes("unstaged") && <><p role="note">{t("rs.unstaged")}</p><Paths list={preview.affected} tone=""/></>}
      {(preview.kept?.paths.length ?? 0) > 0 && <><p className="g-muted" role="note">{t("rs.kept")}</p><Paths list={preview.kept!} tone="g-muted"/></>}
      {verdict.warnings.includes("submodules") && <><p className="g-bad" role="note">{t("rs.submodules")}</p><Paths list={preview.submodules!} tone="g-bad"/></>}
      {verdict.refusal === "in-the-way" && <><p className="g-bad" role="note">{t("rs.in-the-way")}</p><Paths list={preview.inTheWay} tone="g-bad"/></>}
      {verdict.needsAcknowledge && <label className="git-dialog-check"><input type="checkbox" checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)}/>{t("rs.ack")}</label>}
    </div>}
  </ConfirmDialog>;
}
