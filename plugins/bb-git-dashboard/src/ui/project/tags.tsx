import { useEffect, useState } from "react";
import type { GitAction, GitResult } from "../../core/git.ts";
import type { Preview } from "../../core/publication.ts";
import { visibleControls } from "../../core/bidi.ts";
import { ConfirmDialog } from "../ci/confirm-dialog.tsx";
import { useT } from "../i18n/use-t.tsx";
import { Dialog } from "../system/dialog.tsx";
import { AccountConfirm, prepareThroughAccount, type AccountSync } from "./account-sync.tsx";

type RunGit = (action: GitAction) => Promise<GitResult>;
type Tags = NonNullable<GitResult["tags"]>;
type Row = Tags["entries"][number];
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

/**
 * The tags of a working copy, newest first: Create (annotated, on HEAD or a commit), Delete (local only, asked first, while the tag
 * is still the one listed) and Push (never forced; a local origin after a confirmation, a network one through the account's preview).
 */
export function Tags({run, pending, revision, sync, copyId, onChanged, onError}: {run: RunGit; pending: boolean; revision: number;
  /** Writes through the copy's linked account, for a network origin. */
  sync?: AccountSync | undefined; copyId?: string | undefined;
  onChanged(): void; onError(cause: unknown): void}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [more, setMore] = useState(false);
  const [cut, setCut] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Row | null>(null);
  const [pushing, setPushing] = useState<{row: Row; origin: string} | null>(null);
  const [account, setAccount] = useState<Preview | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const take = (tags: Tags | undefined) => { setRows(tags?.entries ?? []); setMore(tags?.more ?? false); setCut(tags?.truncated ?? false); };
  // The first page is read while the section is unfolded and again when the copy changes; a late answer is dropped.
  useEffect(() => {
    let active = true;
    if (open) run({kind: "tags"}).then(value => { if (active) take(value.tags); }, cause => { if (active) onError(cause); });
    return () => { active = false; };
  }, [open, run, revision, onError]);
  const older = () => {
    setBusy(true);
    run({kind: "tags", offset: rows?.length ?? 0}).then(value => { setRows(current => [...(current ?? []), ...(value.tags?.entries ?? [])]); setMore(value.tags?.more ?? false); }, onError).finally(() => setBusy(false));
  };
  // Push: a local origin is confirmed here; a network one answers ACCOUNT_TRANSPORT_REQUIRED and goes through the account's preview.
  const push = async (row: Row) => {
    setBusy(true);
    setNotice("");
    try {
      const origin = await run({kind: "localOrigin"}).catch(cause => { if (sync && copyId && message(cause).startsWith("ACCOUNT_TRANSPORT_REQUIRED")) return null; throw cause; });
      if (origin?.text) setPushing({row, origin: origin.text});
      else if (sync && copyId) setAccount(await prepareThroughAccount(sync, {kind: "pushTag", copyId, name: row.name}));
    } catch (cause) { onError(cause); } finally { setBusy(false); }
  };
  const off = pending || busy;
  return <details className="git-changes-outgoing git-changes-tags" open={open} onToggle={event => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
    <summary className="g-sec">{t("tg.title")} <span className="g-num">{rows?.length ?? ""}</span></summary>
    <p><button type="button" className="g-btn sm" disabled={off} onClick={() => setCreating(true)}>{t("tg.new")}</button></p>
    {notice && <p className="g-muted" role="status">{notice}</p>}
    {rows === null ? <p className="g-muted" role="status">{t("pg.reading")}</p> : <ul className="git-changes-commits">
      {rows.map(row => <li key={row.name}>
        <bdi className="g-mono">{visibleControls(row.name)}</bdi> <span className="g-chip line">{t(row.type === "annotated" ? "tg.annotated" : "tg.light")}</span>{" "}
        <span className="g-mono g-muted">{(row.target ?? row.object).slice(0, 7)}</span> {row.message}
        <span className="git-changes-stash-actions">
          <button type="button" className="g-btn sm" disabled={off} onClick={() => void push(row)}>{t("tg.push")}</button>
          <button type="button" className="g-btn ghost sm" disabled={off} onClick={() => setDeleting(row)}>{t("tg.delete")}</button>
        </span>
      </li>)}
      {!rows.length && <li className="g-muted">{t("tg.empty")}</li>}
    </ul>}
    {more && <button type="button" className="g-btn ghost sm" disabled={off} onClick={older}>{t("tg.more")}</button>}
    {cut && <p className="g-muted">{t("tg.cut")}</p>}
    {creating && <CreateTag run={run} onClose={() => setCreating(false)} onDone={result => { take(result.tags); onChanged(); }}/>}
    {deleting && <ConfirmDialog title={t("tg.delete-title")} lines={[t("tg.delete-line", {name: visibleControls(deleting.name), hash: (deleting.target ?? deleting.object).slice(0, 7)}), t("tg.delete-effect")]}
      onConfirm={async () => { const result = await run({kind: "tagDelete", name: deleting.name, expected: deleting.object}); take(result.tags); onChanged(); }} onClose={() => setDeleting(null)}/>}
    {pushing && <ConfirmDialog title={t("tg.push-title")} lines={[t("tg.push-line", {name: visibleControls(pushing.row.name), object: pushing.row.object.slice(0, 12), where: pushing.origin}), t("tg.push-effect")]}
      onConfirm={async () => {
        const result = await run({kind: "tagPush", name: pushing.row.name, expected: pushing.row.object, destination: pushing.origin});
        setNotice(t(result.text === "TAG_PRESENT" ? "tg.present" : "tg.pushed", {name: pushing.row.name}));
      }} onClose={() => setPushing(null)}/>}
    {account && sync && <AccountConfirm title={t("tg.account-push")} preview={account} sync={sync} onClose={() => setAccount(null)}
      onDone={outcome => { setAccount(null); setNotice(t(outcome.summary.some(line => line.startsWith("Already on the server")) ? "tg.present" : "tg.pushed", {name: account.action.kind === "pushTag" ? account.action.name : ""})); onChanged(); }}/>}
  </details>;
}

/** The form of a new annotated tag: its name, the commit (HEAD when blank) and the message, with what the server-side check says of the name. */
function CreateTag({run, onDone, onClose}: {run: RunGit; onDone(result: GitResult): void; onClose(): void}) {
  const t = useT();
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [text, setText] = useState("");
  const [seen, setSeen] = useState<NonNullable<GitResult["tagPreview"]> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // What the tag would be made on, read as the name and the commit are typed; a late answer is dropped.
  useEffect(() => {
    let active = true;
    setSeen(null);
    if (!name.trim()) return;
    run({kind: "tagPreview", name: name.trim(), ...(target.trim() ? {target: target.trim()} : {})}).then(value => { if (active) { setSeen(value.tagPreview ?? null); setError(""); } }, cause => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [name, target, run]);
  const create = async () => {
    setBusy(true);
    setError("");
    try { onDone(await run({kind: "tagCreate", name: name.trim(), message: text.trim(), target: seen!.target})); onClose(); }
    catch (cause) { setError(message(cause)); setBusy(false); }
  };
  return <Dialog title={t("tg.create-title")} busy={busy} onClose={onClose} actions={<>
    <button type="button" className="g-btn" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
    <button type="button" className="g-btn pri" disabled={busy || !name.trim() || !text.trim() || !seen || seen.exists} onClick={() => void create()}>{t("tg.create")}</button>
  </>}>
    <label>{t("tg.name")}<input className="g-inp" value={name} maxLength={250} autoFocus onChange={event => setName(event.target.value)}/></label>
    <label>{t("tg.target")}<input className="g-inp g-mono" value={target} maxLength={250} onChange={event => setTarget(event.target.value)}/></label>
    <label>{t("tg.message")}<textarea className="g-inp" value={text} maxLength={2000} onChange={event => setText(event.target.value)}/></label>
    {seen && (seen.exists ? <p className="g-warn" role="note">{t("tg.taken")}</p> : <p className="g-muted" role="note">{t("tg.will", {hash: seen.target.slice(0, 7), subject: seen.targetSubject})}</p>)}
    {error && <p className="g-bad" role="alert">{error}</p>}
  </Dialog>;
}
