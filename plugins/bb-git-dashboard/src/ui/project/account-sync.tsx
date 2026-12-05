import { useEffect, useRef, useState } from "react";
import { closingState, parseReviewers, toggleClosing, type PullDefaults } from "../../core/pull-defaults.ts";
import { createLimitation } from "../../core/pulls/capabilities.ts";
import type { Forge } from "../../core/pulls/model.ts";
import type { Preview, RemoteOutcome } from "../../core/publication.ts";
import { prepareThroughAccount, type AccountSync } from "./account-write.ts";

export { prepareThroughAccount, type AccountSync };
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);
import { useT } from "../i18n/use-t.tsx";
import { Dialog } from "../system/dialog.tsx";

/**
 * What the server will do through the account, line by line; Confirm runs it once and says how it ended. The server
 * spends the preview on that one try: after a failure only Close is left, and a new try asks for a new preview.
 * An outcome the server could not learn ("unknown") is passed on as done-or-not, never as not done.
 */
export function AccountConfirm({title, preview, sync, onDone, onClose}: {title: string; preview: Preview; sync: AccountSync;
  onDone(outcome: RemoteOutcome): void; onClose(): void}) {
  const t = useT();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [spent, setSpent] = useState(false);
  const confirm = async () => {
    if (spent) return;
    setSpent(true);
    setPending(true);
    setError("");
    try {
      const outcome = await sync.publish(preview.id);
      if (outcome.status === "failed") setError(t("pg.account-failed", {code: outcome.code ?? outcome.status}));
      else onDone(outcome);
    } catch (cause) { setError(message(cause)); }
    finally { setPending(false); }
  };
  return <Dialog title={title} busy={pending} wide onClose={onClose} actions={<>
    <button type="button" className="g-btn" disabled={pending} onClick={onClose}>{spent ? t("pg.account-close") : t("common.cancel")}</button>
    {!spent || pending ? <button type="button" className="g-btn pri" disabled={pending} onClick={() => void confirm()}>{pending ? t("pg.account-working") : t("pg.account-confirm")}</button> : null}
  </>}>
    <p className="g-muted">{t("pg.account-what")}</p>
    <ul className="git-account-lines">{preview.lines.map((line, index) => <li key={index} className="g-mono">{line}</li>)}</ul>
    {error && <p className="g-banner bad git-account-error" role="alert">{error}{spent ? " " + t("pg.account-again") : ""}</p>}
  </Dialog>;
}

/**
 * A pull request from the copy's branch: base, title and description, then the server's preview before anything is sent.
 * The fields start from what the branch holds (`read`: its commits, the forge's template, issue numbers) and stay the
 * owner's to edit; while that is read, or if it cannot be, the form is usable as it is.
 */
export function CreatePullDialog({branch, head, base: initialBase, sync, read, onPrepared, onClose}: {branch: string; head: string; sync: AccountSync;
  /** The base to start from: the branch the upstream tracks on origin, else main. */
  base: string;
  /** Reads what a new pull request of the branch starts from; local to the copy. */
  read(forge: Forge, base: string): Promise<PullDefaults>;
  onPrepared(preview: Preview): void; onClose(): void}) {
  const t = useT();
  const [base, setBase] = useState(initialBase);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState(false);
  const [reviewers, setReviewers] = useState("");
  const [forge, setForge] = useState<Forge | null>(null);
  const [defaults, setDefaults] = useState<PullDefaults | null>(null);
  const [reading, setReading] = useState(true);
  const [readError, setReadError] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  // What the owner typed before the defaults arrived is kept.
  const typed = useRef({title: false, body: false});
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const target = await sync.target();
        const kind = target ? await sync.forge(target.accountId) : null;
        if (!kind) throw new Error("NO_ACCOUNT_LINK");
        if (active) setForge(kind);
        const value = await read(kind, initialBase);
        if (!active) return;
        setDefaults(value);
        if (!typed.current.title) setTitle(value.title);
        if (!typed.current.body) setBody(value.body);
      } catch (cause) { if (active) setReadError(explain(message(cause), t)); }
      finally { if (active) setReading(false); }
    })();
    return () => { active = false; };
  // The defaults are read once, for the base the dialog opened with.
  }, [sync, read, initialBase]);
  const people = parseReviewers(forge ?? "github", reviewers);
  const peopleProblem = people.invalid.length ? t("pg.pr-reviewers-bad", {names: people.invalid.join(", ")}) : people.tooMany ? t("pg.pr-reviewers-many")
    : people.problem === "azure-id" ? t("pg.pr-reviewers-azure") : "";
  const draftLimit = forge ? createLimitation(forge, "draft") : null;
  const reviewerLimit = forge && people.names.length ? createLimitation(forge, "reviewers") : null;
  const ready = base.trim() && title.trim() && base.trim() !== branch && !peopleProblem && !reviewerLimit && !(draft && draftLimit);
  const submit = async () => {
    if (!ready) return;
    setPending(true);
    setError("");
    try {
      onPrepared(await prepareThroughAccount(sync, {kind: "pull", action: {kind: "create", head: branch, expected: head, base: base.trim(), title: title.trim(), body,
        ...(draft ? {draft: true} : {}), ...(people.names.length ? {reviewers: people.names} : {})}}));
    }
    catch (cause) { setError(explain(message(cause), t)); }
    finally { setPending(false); }
  };
  const closing = defaults?.closing === "closes" ? defaults.closes : [];
  return <Dialog title={t("pg.create-pr")} busy={pending} wide onClose={onClose} actions={<>
    <button type="button" className="g-btn" disabled={pending} onClick={onClose}>{t("common.cancel")}</button>
    <button type="button" className="g-btn pri" disabled={pending || !ready} onClick={() => void submit()}>{t("pg.create-pr-next")}</button>
  </>}>
    <form className="git-account-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <p className="git-push-where"><span className="g-branch">{branch}</span> → <span className="g-branch">{base || "…"}</span></p>
      <label>{t("pg.pr-base")}<input className="g-inp" value={base} onChange={event => setBase(event.target.value)} maxLength={250}/></label>
      <label>{t("pg.pr-title")}<input className="g-inp" value={title} onChange={event => { typed.current.title = true; setTitle(event.target.value); }} maxLength={220} autoFocus/></label>
      <label>{t("pg.pr-body")}<textarea className="g-inp" value={body} onChange={event => { typed.current.body = true; setBody(event.target.value); }} maxLength={8000} rows={5}/></label>
      {reading && <p className="g-muted" role="status">{t("pg.pr-defaults-loading")}</p>}
      {readError && <p className="g-muted" role="status">{t("pg.pr-defaults-failed", {reason: readError})}</p>}
      {defaults && <p className="g-muted">{defaults.template ? t("pg.pr-template", {path: defaults.template}) : t("pg.pr-no-template")}
        {defaults.otherTemplates.length > 0 && " " + t("pg.pr-templates-other", {list: defaults.otherTemplates.join(", ")})}</p>}
      {closing.length > 0 && <fieldset className="git-pr-closes">
        <legend>{t("pg.pr-closes")}</legend>
        {closing.map(row => {
          const state = closingState(body, row.number);
          return <label key={row.number} className="git-check-row" title={state === "inline" ? t("pg.pr-closes-inline") : undefined}><input type="checkbox" checked={state !== "off"} disabled={state === "inline"}
            onChange={event => { typed.current.body = true; setBody(toggleClosing(body, row.number, event.target.checked)); }}/> {t("pg.pr-closes-line", {n: row.number})}{state === "inline" ? " — " + t("pg.pr-closes-inline") : ""}</label>;
        })}
        {defaults && defaults.basis.moreCloses > 0 && <p className="g-muted">{t("pg.pr-closes-more", {n: defaults.basis.moreCloses})}</p>}
      </fieldset>}
      {defaults?.closing === "none" && defaults.closes.length > 0 && <p className="g-muted">{t("pg.pr-closes-none", {list: defaults.closes.map(row => "#" + row.number).join(", ")})}</p>}
      <label className="git-check-row"><input type="checkbox" checked={draft && !draftLimit} disabled={draftLimit !== null} title={draftLimit ?? undefined} onChange={event => setDraft(event.target.checked)}/> {t("pg.pr-draft")}</label>
      {draftLimit && <p className="g-muted">{draftLimit}</p>}
      <label>{t("pg.pr-reviewers")}<input className="g-inp" value={reviewers} onChange={event => setReviewers(event.target.value)} maxLength={1100} placeholder={t("pg.pr-reviewers-hint")}/></label>
      {peopleProblem && <p className="g-bad" role="alert">{peopleProblem}</p>}
      {reviewerLimit && <p className="g-bad" role="alert">{reviewerLimit}</p>}
    </form>
    {error && <p className="g-banner bad" role="alert">{error}</p>}
  </Dialog>;
}

/** A copy without a linked account repository is told where to link one; other codes are shown as the server gave them. */
export function explain(text: string, t: ReturnType<typeof useT>): string {
  return text.startsWith("NO_ACCOUNT_LINK") ? t("pg.account-unlinked") : text;
}
