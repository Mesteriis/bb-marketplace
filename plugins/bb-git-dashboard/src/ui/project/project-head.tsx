import { useCallback, useEffect, useState } from "react";
import type { GitAction, GitResult } from "../../core/git.ts";
import type { Preview } from "../../core/publication.ts";
import type { Copy } from "../../core/workspace.ts";
import { useT } from "../i18n/use-t.tsx";
import { Dialog } from "../system/dialog.tsx";
import { Icon } from "../system/icon.tsx";
import { AccountConfirm, CreatePullDialog, explain, prepareThroughAccount, type AccountSync } from "./account-sync.tsx";
import { leaseFor } from "./push-lease.ts";
import { PullDialog } from "./pull-dialog.tsx";
import "./project.css";

type RunGit = (action: GitAction) => Promise<GitResult>;
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);
/** A new pull request's base: the branch the upstream tracks when it is another one (feature → origin/develop), else main. */
const baseOf = (upstream: string | undefined | null, branch: string) => {
  const name = upstream?.replace(/^[^/]+\//, "");
  return name && name !== branch ? name : "main";
};

/**
 * The head of a copy's page: its name, branch and sync, and Fetch, Pull and Push — Push asks first, in a dialog.
 * A network origin is fetched from and pushed to through the copy's linked account, after the server's preview;
 * the same account opens a pull request from the branch.
 */
export function ProjectHead({copy, run, refresh, onChanged, onState, sync}: {copy: Copy; run: RunGit; refresh: number;
  /** Writes through the copy's linked account; without it a network origin is only named as the reason. */
  sync?: AccountSync;
  /** The status the head read, for the page's counts (Code: the changed files). */
  onState?(state: GitResult): void;
  /** A head action changed the copy: the page reads it again. */
  onChanged(): void}) {
  const t = useT();
  const [state, setState] = useState<GitResult | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [push, setPush] = useState<{head: string; branch: string; origin: string | null; lease: string | null} | null>(null);
  const [account, setAccount] = useState<{title: string; preview: Preview} | null>(null);
  const [creating, setCreating] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [notice, setNotice] = useState("");
  const [noticeWarn, setNoticeWarn] = useState(false);
  // Create pull request shows only for a copy linked to an account repository.
  const [linked, setLinked] = useState(false);
  useEffect(() => {
    let active = true;
    if (sync) sync.target().then(target => { if (active) setLinked(target !== null); }, () => { if (active) setLinked(false); });
    return () => { active = false; };
  }, [sync, refresh]);
  useEffect(() => {
    let active = true;
    run({kind: "status"}).then(value => { if (active) { setState(value); onState?.(value); } }, cause => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [run, refresh, onState]);
  // `quiet`: the caller shows the failure itself (the push dialog), so the head does not say it twice.
  const act = useCallback(async (action: GitAction, quiet = false) => {
    setPending(true);
    setError("");
    try { await run(action); onChanged(); }
    catch (cause) { if (!quiet) setError(message(cause)); throw cause; }
    finally { setPending(false); }
  }, [run, onChanged]);
  // A network origin answers ACCOUNT_TRANSPORT_REQUIRED: the write goes through the linked account, previewed first.
  const network = (cause: unknown) => sync && message(cause).startsWith("ACCOUNT_TRANSPORT_REQUIRED");
  const throughAccount = async (kind: "fetch" | "push", lease?: string) => {
    if (!sync) return;
    setPending(true);
    try {
      const action = kind === "push" ? {kind, copyId: copy.id, ...(lease ? {lease} : {})} : {kind, copyId: copy.id};
      setAccount({title: t(kind === "fetch" ? "pg.account-fetch" : "pg.account-push"), preview: await prepareThroughAccount(sync, action)});
    }
    catch (cause) { setError(explain(message(cause), t)); }
    finally { setPending(false); }
  };
  const fetch = async () => {
    setNotice("");
    try { await act({kind: "fetch"}, true); }
    catch (cause) { if (network(cause)) await throughAccount("fetch"); else setError(message(cause)); }
  };
  const askPush = async () => {
    if (!state?.head || !state.branch) return;
    const {head, branch} = state;
    setError("");
    setNotice("");
    const lease = await leaseFor(run, state);
    try {
      const origin = await run({kind: "localOrigin"});
      if (origin.text) setPush({head, branch, origin: origin.text, lease});
      // A network origin goes through the account at once, unless a force push could be wanted: then the dialog asks first.
      else setError("NO_ORIGIN");
    } catch (cause) {
      if (!network(cause)) setError(message(cause));
      else if (lease) setPush({head, branch, origin: null, lease});
      else await throughAccount("push");
    }
  };
  const name = copy.repositoryName ?? copy.root.split(/[\\/]/).pop() ?? copy.root;
  const ahead = state?.ahead ?? 0, behind = state?.behind ?? 0;
  return <header className="g-head git-project-head">
    <h1>{name}</h1>
    {state ? <>
      <span className="g-branch" title={state.upstream ?? undefined}>{state.branch ?? t("pg.detached")}</span>
      <span className="g-num g-muted" title={state.upstream ? t("pg.sync", {ahead, behind}) : undefined}>
        {!state.upstream ? t("pg.no-upstream") : state.ahead === undefined ? t("pg.no-sync")
          : <>↑{ahead} <span className={behind ? "g-warn" : undefined}>↓{behind}</span></>}</span>
    </> : <span className="g-muted" role="status">{t("pg.reading")}</span>}
    <div className="g-actions">
      {sync && linked && <button type="button" className="g-btn ghost" disabled={pending || !state?.head || !state.branch} onClick={() => { setError(""); setNotice(""); setCreating(true); }}>
        <Icon name="GitPullRequest" small/>{t("pg.create-pr")}</button>}
      <button type="button" className="g-btn" disabled={pending || !state} onClick={() => void fetch()}>
        <Icon name="RotateCcw" small/>{t("pg.fetch")}</button>
      <button type="button" className="g-btn" disabled={pending || !state?.upstream} title={state?.upstream ? t("pg.pull-hint", {upstream: state.upstream}) : t("pg.no-pull")}
        onClick={() => { setError(""); setNotice(""); setPulling(true); }}><Icon name="ArrowDown" small/>{t("pg.pull")}</button>
      <button type="button" className="g-btn pri" disabled={pending || !state?.head || !state.branch} onClick={() => void askPush()}>
        <Icon name="ArrowUp" small/>{t("pg.push")}{ahead ? " " + ahead : ""}</button>
    </div>
    {pulling && state?.upstream && <PullDialog run={run} upstream={state.upstream} dirty={!!state.files?.length} onClose={() => setPulling(false)}
      onDone={result => { setNoticeWarn(!!result.sequence); setNotice(t(result.sequence ? "pull.left-conflict" : "pull.done")); onChanged(); }}/>}
    {error && <p className="git-project-head-error g-bad" role="alert">{error}</p>}
    {notice && <p className={"git-project-head-error " + (noticeWarn ? "g-warn" : "g-good")} role="status">{notice}</p>}
    {creating && sync && state?.head && state.branch && <CreatePullDialog branch={state.branch} head={state.head} base={baseOf(state.upstream, state.branch)} sync={sync} onClose={() => setCreating(false)}
      read={(forge, base) => run({kind: "pullDefaults", forge, base}).then(result => { if (!result.defaults) throw new Error("INVALID_INPUT"); return result.defaults; })}
      onPrepared={preview => { setCreating(false); setAccount({title: t("pg.create-pr"), preview}); }}/>}
    {account && sync && <AccountConfirm title={account.title} preview={account.preview} sync={sync} onClose={() => setAccount(null)} onDone={outcome => {
      setAccount(null);
      const refused = outcome.reviewers?.failed ?? [];
      setNoticeWarn(refused.length > 0);
      setNotice(outcome.status === "unknown" ? t("pg.account-unknown")
        : refused.length ? t("pg.pr-created-partial", {n: outcome.pullNumber ?? 0, list: refused.map(row => row.name + " (" + row.code + ")").join(", ")})
        : outcome.kind === "pull" ? (outcome.pullNumber ? t("pg.pr-created", {n: outcome.pullNumber}) : t("pg.pr-created-unnumbered"))
        : outcome.status === "accepted" ? t("pg.account-accepted") : t(outcome.kind === "fetch" ? "pg.account-fetched" : "pg.account-pushed"));
      onChanged();
    }}/>}
    {push && <PushDialog {...push} ahead={ahead} behind={behind} onClose={() => setPush(null)}
      onConfirm={force => push.origin ? act({kind: "push", expected: push.head, branch: push.branch, destination: push.origin, ...(force ? {lease: force} : {})}, true)
        : throughAccount("push", force)}/>}
  </header>;
}

/**
 * Asks before a push. When the server has commits the copy lacks and a lease is offered, a check box turns it into a
 * force push with a lease: the remote branch is replaced only while it is still at the hash shown.
 */
export function PushDialog({head, branch, origin, ahead, behind = 0, lease = null, onConfirm, onClose}: {head: string; branch: string;
  /** Where it goes; null when the push goes through the copy's account instead. */
  origin: string | null; ahead: number; behind?: number;
  /** The remote branch's hash as last fetched, offered for a force push. */
  lease?: string | null;
  onConfirm(lease?: string): Promise<void>; onClose(): void}) {
  const t = useT();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [force, setForce] = useState(false);
  const forced = force && !!lease;
  const confirm = async () => {
    setPending(true);
    setError("");
    try { await onConfirm(forced ? lease! : undefined); onClose(); }
    catch (cause) { setError(message(cause)); setPending(false); }
  };
  return <Dialog title={t("pg.push-title")} busy={pending} onClose={onClose} actions={<>
    <button type="button" className="g-btn" disabled={pending} onClick={onClose}>{t("common.cancel")}</button>
    <button type="button" className="g-btn pri" disabled={pending} onClick={() => void confirm()}>{pending ? t("pg.push-working") : t(forced ? "pg.push-force-go" : "pg.push")}</button>
  </>}>
    <p className="git-push-what">{ahead ? t("pg.push-commits", {n: ahead}) + " · " : ""}<span className="g-mono">{head.slice(0, 12)}</span></p>
    <p className="git-push-where" title={origin ?? undefined}><span className="g-branch">{branch}</span> → {origin ? <span className="g-mono">origin/{branch}</span> : t("pg.push-account")}</p>
    {lease && behind > 0 && <label className="git-dialog-check"><input type="checkbox" checked={force} disabled={pending} onChange={event => setForce(event.target.checked)}/>
      {t("pg.push-force", {branch, tip: lease.slice(0, 12)})}</label>}
    {forced && <p className="g-warn" role="note">{t("pg.push-force-warn", {n: behind})}</p>}
    {error && <p className="g-bad" role="alert">{error}</p>}
  </Dialog>;
}
