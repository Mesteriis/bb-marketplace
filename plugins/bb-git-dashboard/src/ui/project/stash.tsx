import { useEffect, useState } from "react";
import type { GitAction, GitResult } from "../../core/git.ts";
import { ago } from "../../core/i18n/time.ts";
import { ConfirmDialog } from "../ci/confirm-dialog.tsx";
import { useLanguage, useT } from "../i18n/use-t.tsx";

type RunGit = (action: GitAction) => Promise<GitResult>;
type Entry = NonNullable<GitResult["stashes"]>[number];
type Mode = "all" | "untracked" | "staged";
const modes: Mode[] = ["all", "untracked", "staged"];

/**
 * The stash of a working copy: the saved entries (newest first) with Apply, Pop, Drop and the entry's diff, and a form
 * that saves the current changes. An entry is named by its hash; Drop asks first. A pop that conflicts keeps its entry
 * and names the files, which the conflict editor then resolves.
 */
export function Stash({run, pending, revision, onChanged, onResolve, onError}: {run: RunGit; pending: boolean; revision: number;
  onChanged(): void; onResolve(path: string): void; onError(cause: unknown): void}) {
  const t = useT();
  const {language} = useLanguage();
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [message, setMessage] = useState("");
  const [mode, setMode] = useState<Mode>("all");
  const [busy, setBusy] = useState(false);
  const [dropping, setDropping] = useState<Entry | null>(null);
  const [shown, setShown] = useState<{hash: string; text: string} | null>(null);
  const [conflicts, setConflicts] = useState<string[]>([]);
  // The list is read while it is unfolded and again when the copy changes; a late answer is dropped.
  useEffect(() => {
    let active = true;
    if (open) run({kind: "stashList"}).then(value => { if (active) setEntries(value.stashes ?? []); }, cause => { if (active) onError(cause); });
    return () => { active = false; };
  }, [open, run, revision, onError]);
  const perform = async (action: GitAction) => {
    const result = await run(action);
    setEntries(result.stashes ?? []);
    setConflicts(result.stashOutcome?.conflicts ?? []);
    setShown(null);
    onChanged();
  };
  const attempt = async (action: GitAction, done?: () => void) => {
    setBusy(true);
    try { await perform(action); done?.(); } catch (cause) { onError(cause); } finally { setBusy(false); }
  };
  const diff = (entry: Entry) => {
    if (shown?.hash === entry.hash) { setShown(null); return; }
    run({kind: "stashShow", stash: entry.hash}).then(value => setShown({hash: entry.hash, text: value.text ?? ""}), onError);
  };
  const off = pending || busy;
  return <details className="git-changes-outgoing git-changes-stash" open={open} onToggle={event => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
    <summary className="g-sec">{t("sh.title")} <span className="g-num">{entries?.length ?? ""}</span></summary>
    <form className="git-changes-stash-save" onSubmit={event => { event.preventDefault(); void attempt({kind: "stashSave", mode, ...(message.trim() ? {message: message.trim()} : {})}, () => setMessage("")); }}>
      <input className="g-inp" aria-label={t("sh.message")} placeholder={t("sh.message")} maxLength={500} value={message} onChange={event => setMessage(event.target.value)}/>
      <select className="g-inp" aria-label={t("sh.mode")} value={mode} onChange={event => setMode(event.target.value as Mode)}>
        {modes.map(name => <option key={name} value={name}>{t(("sh.mode." + name) as "sh.mode.all")}</option>)}</select>
      <button type="submit" className="g-btn sm" disabled={off}>{t("sh.save")}</button>
    </form>
    {conflicts.length > 0 && <div className="g-banner bad" role="alert">
      <p>{t("sh.conflict", {n: conflicts.length})}</p>
      {conflicts.map(path => <p key={path}><span className="g-mono">{path}</span> <button type="button" className="g-btn sm" onClick={() => onResolve(path)}>{t("pg.resolve")}</button></p>)}
    </div>}
    {entries === null ? <p className="g-muted" role="status">{t("pg.reading")}</p> : <ul className="git-changes-commits">
      {entries.map(entry => <li key={entry.hash}>
        <span className="g-mono g-muted">{entry.hash.slice(0, 7)}</span> {entry.message} <span className="g-muted">{ago(language, Date.now(), entry.date)}</span>
        <span className="git-changes-stash-actions">
          <button type="button" className="g-btn ghost sm" onClick={() => diff(entry)}>{t(shown?.hash === entry.hash ? "sh.hide" : "sh.show")}</button>
          <button type="button" className="g-btn sm" disabled={off} onClick={() => void attempt({kind: "stashApply", stash: entry.hash})}>{t("sh.apply")}</button>
          <button type="button" className="g-btn sm" disabled={off} onClick={() => void attempt({kind: "stashPop", stash: entry.hash})}>{t("sh.pop")}</button>
          <button type="button" className="g-btn ghost sm" disabled={off} onClick={() => setDropping(entry)}>{t("sh.drop")}</button>
        </span>
        {shown?.hash === entry.hash && <pre className="git-changes-plain">{shown.text || t("pg.no-diff")}</pre>}
      </li>)}
      {!entries.length && <li className="g-muted">{t("sh.empty")}</li>}
    </ul>}
    {dropping && <ConfirmDialog title={t("sh.drop-title")} lines={[t("sh.drop-line", {message: dropping.message}), t("sh.drop-effect")]}
      onConfirm={() => perform({kind: "stashDrop", stash: dropping.hash})} onClose={() => setDropping(null)}/>}
  </details>;
}
