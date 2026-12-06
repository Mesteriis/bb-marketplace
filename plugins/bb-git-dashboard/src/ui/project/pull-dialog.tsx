import { useEffect, useState } from "react";
import type { GitAction, GitResult } from "../../core/git.ts";
import { visibleControls } from "../../core/bidi.ts";
import { useT } from "../i18n/use-t.tsx";
import { Dialog } from "../system/dialog.tsx";

type RunGit = (action: GitAction) => Promise<GitResult>;
type Mode = "ff-only" | "merge" | "rebase";
const modes: Mode[] = ["ff-only", "merge", "rebase"];
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

/**
 * Pull: how the upstream comes in. Fast-forward only is the default and acts at once as it always did; a merge or a rebase is
 * previewed first (what comes, what is rewritten, what the server already has) and goes only at the head and upstream shown. A
 * rebase over commits the server already has needs the owner's tick.
 */
export function PullDialog({run, upstream, dirty, onDone, onClose}: {run: RunGit; upstream: string; dirty: boolean; onDone(result: GitResult): void; onClose(): void}) {
  const t = useT();
  const [mode, setMode] = useState<Mode>("ff-only");
  const [preview, setPreview] = useState<NonNullable<GitResult["pullPreview"]> | null>(null);
  const [ack, setAck] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  // The preview is read when a merge or a rebase is chosen; a late answer for another mode is dropped.
  useEffect(() => {
    let active = true;
    setPreview(null);
    setAck(false);
    if (mode === "ff-only") return;
    run({kind: "pullPreview", mode}).then(value => { if (active) { setPreview(value.pullPreview ?? null); setError(""); } }, cause => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [mode, run]);
  const published = mode === "rebase" && (preview?.published ?? 0) > 0;
  const blocked = mode !== "ff-only" && (!preview || dirty || (published && !ack));
  const go = async () => {
    setPending(true);
    setError("");
    try {
      const result = await run(mode === "ff-only" ? {kind: "fastForward"}
        : {kind: "fastForward", mode, expected: preview!.head, upstream: preview!.upstreamHead, ...(published && ack ? {rewritePublished: true} : {})});
      onDone(result);
      onClose();
    } catch (cause) { setError(message(cause)); setPending(false); }
  };
  return <Dialog title={t("pull.title", {upstream})} busy={pending} onClose={onClose} actions={<>
    <button type="button" className="g-btn" disabled={pending} onClick={onClose}>{t("common.cancel")}</button>
    <button type="button" className="g-btn pri" disabled={pending || blocked} onClick={() => void go()}>{pending ? t("pull.working") : t("pull.go")}</button>
  </>}>
    <fieldset className="git-pull-modes" disabled={pending}>
      <legend>{t("pull.mode")}</legend>
      {modes.map(name => <label key={name} className="git-dialog-check">
        <input type="radio" name="git-pull-mode" checked={mode === name} onChange={() => setMode(name)}/>
        <span><strong>{t(("pull.mode." + name) as "pull.mode.merge")}</strong><br/><span className="g-muted">{t(("pull.mode." + name + ".hint") as "pull.mode.merge.hint")}</span></span>
      </label>)}
    </fieldset>
    {mode !== "ff-only" && dirty && <p className="g-warn" role="alert">{t("pull.dirty")}</p>}
    {mode !== "ff-only" && !preview && !error && <p className="g-muted" role="status">{t("pull.reading")}</p>}
    {preview && <div role="status">
      {preview.upToDate ? <p>{t("pull.up-to-date")}</p> : <>
        <p>{t("pull.counts", {incoming: preview.incoming, outgoing: preview.outgoing})}{preview.fastForward ? " · " + t("pull.ff-possible") : ""}</p>
        {preview.conflicts.length > 0 && <p className="g-warn">{t("pull.conflicts", {list: preview.conflicts.slice(0, 5).map(path => visibleControls(path)).join(", ") + (preview.conflicts.length > 5 ? "…" : "")})}</p>}
        {preview.rewritten.count > 0 && <p>{t("pull.rewrites", {n: preview.rewritten.count})}</p>}
        {published && <>
          <p className="g-warn">{t("pull.published", {n: preview.published})}</p>
          <label className="git-dialog-check"><input type="checkbox" checked={ack} onChange={event => setAck(event.target.checked)}/>{t("pull.ack")}</label>
        </>}
      </>}
    </div>}
    {error && <p className="g-bad" role="alert">{error}</p>}
  </Dialog>;
}
