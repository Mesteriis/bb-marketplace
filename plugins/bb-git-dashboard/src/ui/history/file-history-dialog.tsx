import { useEffect, useRef, useState } from "react";
import type { FileBlame, FileHistoryEntry, FileHistoryPage } from "../../core/history/file.ts";
import { useT } from "../i18n/use-t.tsx";
import { useModal } from "../system/dialog.tsx";
import { message } from "./history-api.ts";
import { PatchView } from "./patch-view.tsx";

/** Where the dialog reads from: `blame` and `patch` are offered only when the source has them. */
export type FileHistorySource = {
  history(path: string, offset: number): Promise<FileHistoryPage>;
  blame?(path: string): Promise<FileBlame>;
  patch?(hash: string, path: string): Promise<{text: string; truncated: boolean}>;
};
const letters: Record<FileHistoryEntry["status"], string> = {added: "A", modified: "M", deleted: "D", renamed: "R", copied: "C", "type-changed": "T", unknown: "?"};
/** The blame table shows this many runs at first and this many more at each press. */
const blameStep = 500;

/** The commits that changed one file, following renames, with the chosen commit's patch of that file and, when the source can, who last changed each line. */
export function FileHistoryDialog({source, path, onClose}: {source: FileHistorySource; path: string; onClose(): void}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  useModal(dialog);
  const [tab, setTab] = useState<"commits" | "blame">("commits");
  const [entries, setEntries] = useState<FileHistoryEntry[]>([]);
  const [more, setMore] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState<FileHistoryEntry | null>(null);
  const [patch, setPatch] = useState<{text: string; truncated: boolean}>();
  const [patchError, setPatchError] = useState("");
  const [blame, setBlame] = useState<FileBlame>();
  const [blameError, setBlameError] = useState("");
  const [shown, setShown] = useState(blameStep);
  const load = (offset: number) => {
    setError("");
    source.history(path, offset).then(page => {
      setEntries(current => offset === 0 ? page.entries : [...current, ...page.entries]);
      setMore(page.more); setTruncated(page.truncated); setLoaded(true);
    }, cause => { setError(message(cause)); setLoaded(true); });
  };
  useEffect(() => { load(0); }, [source, path]);
  useEffect(() => {
    setPatch(undefined); setPatchError("");
    if (!chosen || !source.patch || !chosen.exact) return;
    let active = true;
    source.patch(chosen.hash, chosen.path).then(value => { if (active) setPatch(value); }, cause => { if (active) setPatchError(message(cause)); });
    return () => { active = false; };
  }, [source, chosen]);
  useEffect(() => {
    if (tab !== "blame" || blame || blameError || !source.blame) return;
    source.blame(path).then(setBlame, cause => setBlameError(message(cause)));
  }, [tab, source, path, blame, blameError]);
  const day = (date: string) => date.slice(0, 10);
  return <dialog ref={dialog} className="g-dialog wide git-file-history" aria-labelledby="git-file-history-title" onCancel={event => { event.preventDefault(); onClose(); }}>
    <h2 id="git-file-history-title">{t("fh.title")} <bdi className="g-mono">{path}</bdi></h2>
    <div className="g-dialog-body">
      {source.blame && <div role="tablist" className="git-file-history-tabs">
        <button type="button" role="tab" aria-selected={tab === "commits"} className="g-btn sm" onClick={() => setTab("commits")}>{t("fh.commits")}</button>
        <button type="button" role="tab" aria-selected={tab === "blame"} className="g-btn sm" onClick={() => setTab("blame")}>{t("fh.blame")}</button>
      </div>}
      {tab === "commits" && <>
        <p className="g-muted">{t("fh.note")}</p>
        {error && <div className="g-banner bad" role="alert">{error}</div>}
        {!loaded && <p className="g-state-page" role="status">{t("fh.loading")}</p>}
        {loaded && !error && !entries.length && <p className="g-state-page">{t("fh.empty")}</p>}
        {entries.length > 0 && <ul className="git-history-rows git-file-history-rows" aria-label={t("fh.commits")}>{entries.map(entry => <li key={entry.hash}>
          <button type="button" className="git-history-row" aria-current={chosen?.hash === entry.hash ? "true" : undefined} onClick={() => setChosen(entry)}>
            <span className="git-history-status" data-status={entry.status} title={entry.status}>{letters[entry.status]}</span>
            <code>{entry.short}</code>
            <span className="git-history-subject"><bdi>{entry.subject}</bdi></span>
            {entry.previousPath && <span className="g-muted git-history-meta">{t("fh.formerly")} <bdi>{entry.previousPath}</bdi></span>}
            <span className="g-muted git-history-meta"><bdi>{entry.authorName}</bdi> · <time dateTime={entry.date}>{day(entry.date)}</time></span>
          </button></li>)}</ul>}
        {truncated && <p className="g-warn" role="note">{t("fh.truncated")}</p>}
        {more && <button type="button" className="g-btn sm" onClick={() => load(entries.length)}>{t("fh.more")}</button>}
        {chosen && <div className="git-history-file">
          <div className="git-history-file-head"><strong><bdi>{chosen.path}</bdi></strong> <code>{chosen.short}</code></div>
          {!source.patch ? <p className="g-muted git-history-note">{t("fh.no-patch")}</p>
            : !chosen.exact ? <p className="g-muted git-history-note">{t("fh.odd-path")}</p>
            : patchError ? <div className="g-banner bad" role="alert">{patchError}</div>
            : patch === undefined ? <p className="g-state-page" role="status">{t("hs.loading-patch")}</p>
            : <PatchView text={patch.text} path={chosen.path} wrap={false} truncated={patch.truncated} label={t("hs.patch-of", {path: chosen.path})}/>}
        </div>}
      </>}
      {tab === "blame" && <>
        {blameError && <div className="g-banner bad" role="alert">{blameError}</div>}
        {!blame && !blameError && <p className="g-state-page" role="status">{t("fh.loading")}</p>}
        {blame && <>
          <p className="g-muted">{t("fh.blame-note", {n: blame.lines})}</p>
          <table className="git-file-blame" aria-label={t("fh.blame")}>
            <thead><tr><th>{t("fh.lines")}</th><th>{t("hs.f.commit")}</th><th>{t("hs.f.author")}</th><th>{t("fh.subject")}</th></tr></thead>
            <tbody>{blame.ranges.slice(0, shown).map(range => {
              const commit = blame.commits[range.hash];
              return <tr key={range.line}>
                <td className="g-num">{range.lines > 1 ? range.line + "–" + (range.line + range.lines - 1) : range.line}</td>
                <td><code>{commit?.short ?? range.hash.slice(0, 7)}</code></td>
                <td><bdi>{commit?.authorName}</bdi> <span className="g-muted">{commit && day(commit.date)}</span></td>
                <td><bdi>{commit?.subject}</bdi></td></tr>;
            })}</tbody>
          </table>
          {blame.ranges.length > shown && <button type="button" className="g-btn sm" onClick={() => setShown(value => value + blameStep)}>{t("fh.more")}</button>}
        </>}
      </>}
    </div>
    <div className="g-dialog-actions"><button type="button" className="g-btn" onClick={onClose}>{t("fh.close")}</button></div>
  </dialog>;
}
