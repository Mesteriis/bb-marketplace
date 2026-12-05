import { useEffect, useState } from "react";
import type { GitAction, GitResult } from "../../core/git.ts";
import { ago } from "../../core/i18n/time.ts";
import { ConfirmDialog } from "../ci/confirm-dialog.tsx";
import { useLanguage, useT } from "../i18n/use-t.tsx";

type RunGit = (action: GitAction) => Promise<GitResult>;
type Reflog = NonNullable<GitResult["reflog"]>;
type Row = Reflog["entries"][number];

/**
 * The reflog of HEAD, newest first: what each entry was, when, and where HEAD went. The latest change that can be undone
 * has an Undo button, confirmed first; every other row says why it cannot be (a later change came after it, a clone…).
 * Undo goes back to before that one entry while HEAD is still where the list showed it.
 */
export function Reflog({run, head, pending, revision, onChanged, onError}: {run: RunGit; head: string | null; pending: boolean; revision: number;
  onChanged(): void; onError(cause: unknown): void}) {
  const t = useT();
  const {language} = useLanguage();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [more, setMore] = useState(false);
  const [cut, setCut] = useState(false);
  const [asking, setAsking] = useState<Row | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  // The first page is read while the section is unfolded and again when the copy changes; a late answer is dropped.
  useEffect(() => {
    let active = true;
    if (open) run({kind: "reflog"}).then(value => { if (active) { setRows(value.reflog?.entries ?? []); setMore(value.reflog?.more ?? false); setCut(value.reflog?.truncated ?? false); } }, cause => { if (active) onError(cause); });
    return () => { active = false; };
  }, [open, run, revision, onError]);
  const older = () => {
    setBusy(true);
    run({kind: "reflog", offset: rows?.length ?? 0}).then(value => {
      setRows(current => [...(current ?? []), ...(value.reflog?.entries ?? [])]);
      setMore(value.reflog?.more ?? false);
    }, onError).finally(() => setBusy(false));
  };
  const first = rows?.find(row => row.undoable)?.id;
  const lines = (row: Row) => [
    row.how === "switch" ? t("rl.undo.switch", {name: row.switchTo ?? ""}) : t(row.how === "soft" ? "rl.undo.soft" : "rl.undo.keep", {hash: (row.target ?? "").slice(0, 7)}),
    ...(row.note ? [t("rl.note.reset")] : []),
  ];
  const label = (row: Row) => t(("rl.kind." + row.kind) as "rl.kind.commit");
  return <details className="git-changes-outgoing git-changes-reflog" open={open} onToggle={event => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
    <summary className="g-sec">{t("rl.title")} <span className="g-num">{rows?.length ?? ""}</span></summary>
    {done && <p className="g-muted" role="status">{t("rl.undone")}</p>}
    {rows === null ? <p className="g-muted" role="status">{t("pg.reading")}</p> : <ul className="git-changes-commits">
      {rows.map(row => <li key={row.id + row.selector}>
        <span className="g-mono g-muted">{row.selector}</span> <span className="g-mono g-muted">{row.hash.slice(0, 7)}</span> <strong>{label(row)}</strong> <bdi>{row.subject}</bdi>{" "}
        <span className="g-muted" title={row.time.replace("T", " ").slice(0, 16)}>{ago(language, Date.now(), row.time)}</span>
        {row.id === first ? <span className="git-changes-stash-actions"><button type="button" className="g-btn sm" disabled={pending || busy || head !== row.hash}
          onClick={() => { setDone(false); setAsking(row); }}>{t("rl.undo")}</button></span>
          : row.reason && row.reason !== "no-change" && <span className="g-muted git-changes-reason"> {t(("rl.reason." + row.reason) as "rl.reason.dirty")}</span>}
      </li>)}
      {!rows.length && <li className="g-muted">{t("rl.empty")}</li>}
    </ul>}
    {cut && <p className="g-muted" role="note">{t("rl.truncated")}</p>}
    {more && <button type="button" className="g-btn ghost sm" disabled={busy} onClick={older}>{t("rl.older")}</button>}
    {asking && head && <ConfirmDialog title={t("rl.undo-title", {subject: asking.subject})} lines={lines(asking)}
      onConfirm={async () => { await run({kind: "reflogUndo", entry: asking.id, expected: head}); setDone(true); onChanged(); }}
      onClose={() => setAsking(null)}/>}
  </details>;
}
