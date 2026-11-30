import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import { COMMANDER_EXTENSION_API, negotiateApi } from "../core/extension/api-version.ts";
import type { InstalledExtension } from "../core/wire/rpc.ts";
import { ExtensionModifiedDialog } from "./extension-modified-dialog.tsx";
import { ExtensionSourceDialog } from "./extension-source-dialog.tsx";
import { extensionProblem, type ExtensionActions } from "./extension-actions.ts";
import { Btn, Notice, PfModal, Tag, usePageTitle } from "./profile-ui.tsx";
import { extensionText as t } from "./strings.ts";
import "./profiles.css";
import "./extensions.css";

type Dialog = "remove" | "rollback" | "install" | "update" | "modified";
type Query<T> = { status: "loading" | "error" } | { status: "ready"; value: T };
type List = Awaited<ReturnType<ExtensionActions["list"]>>;
type Journal = Awaited<ReturnType<ExtensionActions["journal"]>>;

const tones = { enabled: "ok", disabled: "muted", incompatible: "warn", crashed: "bad", modified: "warn" } as const;
const hostApi = `${COMMANDER_EXTENSION_API}.0`;

function StateTag({ state }: { state: InstalledExtension["state"] }) {
  return <Tag tone={tones[state]}>{t.states[state]}</Tag>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="cm-ext-section"><h3>{title}</h3>{children}</section>;
}

function PackageDetails({ item }: { item: InstalledExtension }) {
  const { manifest, source, state } = item;
  const apiCompatible = negotiateApi(manifest.api).ok;
  const viewers = manifest.contributes.viewers ?? [];
  const providers = manifest.contributes.providers ?? [];
  return <>
    <Section title={t.package}>
      <dl className="cm-ext-facts">
        <dt>{t.source}</dt><dd className="pf-mono">{source.kind === "git" ? source.url : source.path}</dd>
        {source.kind === "git" && <>
          <dt>{t.ref}</dt><dd><code>{source.ref}</code>{("refType" in source && source.refType === "branch" || "mutable" in source && source.mutable) && <span className="pf-hint">{t.branch}</span>}</dd>
          {"commit" in source && <><dt>{t.commit}</dt><dd><code>{source.commit}</code></dd></>}
        </>}
        <dt>{t.version}</dt><dd><code>{item.version}</code></dd>
        <dt>{t.api}</dt><dd><code>{manifest.api}</code></dd>
        <dt>{t.hostApi}</dt><dd><code>{hostApi}</code></dd>
      </dl>
      {apiCompatible
        ? <Tag tone="ok" icon="Check">{t.compatible}</Tag>
        : <Notice tone="warn" icon="AlertTriangle" title={t.states.incompatible}>
          <span>{t.needsApi(manifest.api)}</span>{". "}{t.supportedApi(hostApi)}
        </Notice>}
      {apiCompatible && state === "incompatible" &&
        <Notice tone="warn" icon="AlertTriangle" title={t.handshake} />}
    </Section>
    <Section title={t.rights}>
      <p>{manifest.permissions.length ? manifest.permissions.map((permission) => t.permissions[permission]).join(", ") : t.none}</p>
      <Notice tone="warn" icon="AlertTriangle" title={t.trust}>{t.trustDetail}</Notice>
    </Section>
    {(viewers.length > 0 || providers.length > 0) && <Section title={t.contribution}>
      {viewers.map((viewer) => <p key={viewer.id}>{t.viewer} · {viewer.title} · {t.priority} {viewer.priority}</p>)}
      {providers.map((provider) => <p key={provider.kind}>{t.provider} · {provider.kind}</p>)}
    </Section>}
    {state === "modified" && <Section title={t.integrity}>
      <Notice tone="warn" icon="ShieldAlert" title={
        item.modified?.status === "differences" ? t.mismatch
          : item.modified?.status === "matches_after_change" ? t.matchesAfterChange : t.reviewIncomplete
      }>{t.suspended}</Notice>
    </Section>}
  </>;
}

function ExtensionJournal({ id, journal, revision }: { id: string; journal: ExtensionActions["journal"]; revision: number }) {
  const [reply, setReply] = useState<Query<Journal>>({ status: "loading" });
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let live = true;
    setReply({ status: "loading" });
    void journal(id).then((value) => { if (live) setReply({ status: "ready", value }); },
      () => { if (live) setReply({ status: "error" }); });
    return () => { live = false; };
  }, [id, journal, reload, revision]);
  return <Section title={t.events}>
    {reply.status === "loading" && <p role="status">{t.journalLoading}</p>}
    {reply.status === "error" && <><p role="alert">{t.journalError}</p><Btn onClick={() => setReload((value) => value + 1)}>{t.retry}</Btn></>}
    {reply.status === "ready" && (reply.value.lines.length ? <ul className="cm-ext-log" aria-label={t.events}>
      {reply.value.lines.map((line, index) => <li key={index}><code>{line.version} {line.source}</code> · {line.text}</li>)}
    </ul> : <p className="pf-hint">{t.noEvents}</p>)}
  </Section>;
}

export function ExtensionsPage({ actions, onBack, onConnections }: {
  actions: ExtensionActions;
  onBack(): void;
  onConnections?(): void;
}) {
  const [list, setList] = useState<Query<List>>({ status: "loading" });
  const [revision, setRevision] = useState(0);
  const [journalRevision, setJournalRevision] = useState(0);
  const [selected, setSelected] = useState<string>();
  const [detail, setDetail] = useState(false);
  const [journal, setJournal] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const title = useRef<HTMLHeadingElement>(null);
  const filesButton = useRef<HTMLButtonElement>(null);
  const focusOnReturn = useRef(false);
  const opener = useRef<HTMLButtonElement>(null);
  const restoreDialogFocus = useRef(false);
  usePageTitle(`${t.title} · Commander`);

  const read = useCallback(async () => {
    try { return { status: "ready", value: await actions.list() } as const; }
    catch { return { status: "error" } as const; }
  }, [actions]);
  const pending = list.status === "ready" && list.value.recovery.status === "pending";
  useEffect(() => {
    let live = true;
    void read().then((result) => { if (live) setList(result); });
    return () => { live = false; };
  }, [read, revision]);
  useEffect(() => {
    if (!pending || busy) return;
    const timer = window.setTimeout(() => setRevision((value) => value + 1), 1000);
    return () => window.clearTimeout(timer);
  }, [pending, list, busy]);

  const packages = list.status === "ready" ? list.value.extensions.filter((item) => item.active) : [];
  const current = packages.find((item) => item.id === selected) ?? packages[0];
  const recovery = list.status === "ready" ? list.value.recovery : null;
  const canChange = !busy && recovery?.status === "ready";
  const canRollback = !!current && list.status === "ready" &&
    list.value.extensions.some((item) => item.id === current.id && !item.active);

  useLayoutEffect(() => {
    if (detail) title.current?.focus();
    else if (focusOnReturn.current) {
      focusOnReturn.current = false;
      if (current) rows.current.get(current.id)?.focus();
    }
  }, [detail, current?.id]);
  useLayoutEffect(() => {
    if (!dialog && restoreDialogFocus.current) {
      restoreDialogFocus.current = false;
      if (opener.current?.isConnected) opener.current.focus();
      else if (detail) title.current?.focus();
      else if (current) rows.current.get(current.id)?.focus();
      else filesButton.current?.focus();
    }
  }, [dialog, detail, current?.id]);

  function backToList() {
    focusOnReturn.current = true;
    setDetail(false);
  }

  function moveFocus(event: KeyboardEvent, index: number) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const next = packages[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) rows.current.get(next.id)?.focus();
  }

  async function refreshList() {
    const result = await read();
    setList(result);
    setJournalRevision((value) => value + 1);
    return result;
  }

  async function refreshModified(id: string) {
    const result = await refreshList();
    if (result.status !== "ready" || !result.value.extensions.some((item) => item.active && item.id === id && item.state === "modified")) {
      setDialog(null);
    }
  }

  async function retryModified(id: string) {
    setBusy(true);
    setProblem(undefined);
    try { await refreshModified(id); }
    finally { setBusy(false); }
  }

  async function run(operation: () => Promise<unknown>, modifiedId?: string) {
    if (busy) return;
    setBusy(true);
    setProblem(undefined);
    try {
      await operation();
      await refreshList();
      setDialog(null);
    } catch (error) {
      setProblem(extensionProblem(error));
      if (modifiedId) await refreshModified(modifiedId);
    } finally {
      setBusy(false);
    }
  }

  function openDialog(kind: Dialog, button: HTMLButtonElement) {
    opener.current = button;
    restoreDialogFocus.current = true;
    setProblem(undefined);
    setDialog(kind);
  }

  const error = problem && <Notice tone="bad" icon="AlertTriangle" title={problem} />;
  return <div className="pf-page cm-ext-page" onKeyDown={(event) => {
    if (event.key === "Escape" && detail && !dialog) {
      event.preventDefault();
      event.stopPropagation();
      backToList();
    }
  }}>
    <div className="cm-ext-content" inert={dialog !== null}>
      <header className="pf-head">
        <nav className="cm-ext-nav" aria-label="Commander">
          <button type="button" className="cm-ext-brand" ref={filesButton} aria-label={t.files} onClick={onBack}>Commander</button>
          <span className="pf-sep" aria-hidden="true">/</span>
          {onConnections && <Btn variant="ghost" onClick={onConnections}>{t.connections}</Btn>}
          <h1 aria-current="page">{t.title}</h1>
        </nav>
        <span className="pf-fill" />
        <span className="pf-hint cm-ext-owner"><Icon name="Lock" />{t.owner}</span>
      </header>
      {recovery?.status === "pending" && <div className="pf-banner" role="status">{t.pending}</div>}
      {recovery?.status === "failed" && <div className="pf-banner">
        <Notice tone="bad" icon="AlertTriangle" title={t.recoveryError}>{t.recoveryReasons[recovery.reason]}</Notice>
        <Btn disabled={busy} onClick={() => void run(actions.retryRecovery)}>{t.retry}</Btn>
      </div>}
      {!dialog && error}
      <div className="cm-ext-layout" data-detail={detail && current ? "" : undefined} data-filled={current ? "" : undefined}>
        <section className="cm-ext-list" aria-label={t.installed}>
          <div className="cm-ext-bar"><strong>{t.installed}</strong><span className="pf-fill" />
            <Btn variant="primary" disabled={!canChange}
              onClick={(event) => openDialog("install", event.currentTarget)}>{t.install}</Btn>
          </div>
          {list.status === "loading" && <div className="cm-ext-loading" aria-busy="true">
            <p role="status"><span className="cm-ext-spinner" aria-hidden="true" />{t.loading}</p><div /><div /><div />
          </div>}
          {list.status === "error" && <div className="cm-ext-empty" role="alert">
            <Icon name="CircleX" /><h2>{t.listError}</h2><p className="pf-hint">{t.listErrorHint}</p>
            <Btn onClick={() => { setList({ status: "loading" }); setRevision((value) => value + 1); }}>{t.retry}</Btn>
          </div>}
          {list.status === "ready" && (packages.length ? <div className="cm-ext-scroll">
            <table className="cm-ext-table" aria-label={t.installed}>
              <thead><tr><th>{t.extension}</th><th>{t.version}</th><th>{t.source}</th><th>{t.state}</th></tr></thead>
              <tbody>{packages.map((item, index) => <tr key={item.id} data-current={item === current ? "" : undefined}>
                <td><button type="button" ref={(node) => { if (node) rows.current.set(item.id, node); else rows.current.delete(item.id); }}
                  aria-current={item === current} onKeyDown={(event) => moveFocus(event, index)}
                  onClick={() => { setSelected(item.id); setDetail(true); setJournal(false); }}>
                  <strong>{item.manifest.name}</strong><span className="pf-mono pf-hint">{item.id}</span>
                </button></td>
                <td className="pf-mono">{item.version}</td><td>{t.sources[item.source.kind]}{item.source.kind === "git" && <> · {item.source.ref}</>}
                  {item.source.kind === "archive" && /\.(?:zip|tgz)$/i.test(item.source.path) && <> {item.source.path.slice(-4).toLowerCase()}</>}
                </td><td><StateTag state={item.state} /></td>
              </tr>)}</tbody>
            </table>
          </div> : <div className="cm-ext-empty"><Icon name="Folder" /><h2>{t.empty}</h2><p className="pf-hint">{t.emptyHint}</p>
            <Btn variant="primary" disabled={!canChange}
              onClick={(event) => openDialog("install", event.currentTarget)}>{t.installEmpty}</Btn>
          </div>)}
          <footer className="pf-status">{packages.length ? t.installedCount(packages.length) : t.title + " Commander"}</footer>
        </section>
        {current && <aside className="cm-ext-inspector" aria-label={current.manifest.name}>
          <header className="cm-ext-card-head">
            <button type="button" className="pf-detail-back cm-ext-list-back" onClick={backToList}>
              <Icon name="ArrowLeft" fallback="ChevronLeft" className="cm-ext-back-arrow" aria-hidden="true" />{t.back}
            </button>
            <h2 ref={title} tabIndex={-1}>{current.manifest.name} <StateTag state={current.state} /></h2>
            <span className="pf-mono pf-hint">{current.id}</span>
          </header>
          <nav className="cm-ext-tabs" aria-label={t.detailSections}>
            <Btn variant="ghost" aria-pressed={!journal} onClick={() => setJournal(false)}>{t.details}</Btn>
            <Btn variant="ghost" aria-pressed={journal} onClick={() => setJournal(true)}>{t.journal}</Btn>
          </nav>
          <div className="cm-ext-scroll cm-ext-card-body">
            {journal ? <ExtensionJournal key={current.id} id={current.id} journal={actions.journal} revision={journalRevision} /> : <PackageDetails item={current} />}
          </div>
          <footer className="cm-ext-card-actions">
            {current.state === "enabled" && <Btn disabled={!canChange} onClick={() => void run(() => actions.disable(current.id))}>{t.disable}</Btn>}
            {(current.state === "disabled" || current.state === "crashed") && <Btn disabled={!canChange}
              onClick={() => void run(() => actions.enable(current.id))}>{current.state === "crashed" ? t.enableAgain : t.enable}</Btn>}
            {current.state === "modified" && <Btn variant="primary" disabled={!canChange}
              onClick={(event) => openDialog("modified", event.currentTarget)}>{t.reviewChanges}</Btn>}
            <Btn disabled={!canChange} onClick={(event) => openDialog("update", event.currentTarget)}>{t.update}</Btn>
            <Btn disabled={!canChange || !canRollback} title={canRollback ? undefined : t.cannotRollback}
              onClick={(event) => openDialog("rollback", event.currentTarget)}>{t.rollback}</Btn>
            <Btn variant="danger" disabled={!canChange} onClick={(event) => openDialog("remove", event.currentTarget)}>{t.remove}</Btn>
          </footer>
        </aside>}
      </div>
    </div>
    {(dialog === "install" || dialog === "update") &&
      <ExtensionSourceDialog target={dialog === "update" ? current : undefined}
        actions={actions} onInstalled={async (item) => {
          setSelected(item.id);
          setJournal(false);
          await refreshList();
        }} close={() => setDialog(null)} />}
    {current?.state === "modified" && dialog === "modified" &&
      <ExtensionModifiedDialog key={current.modified && current.modified.status !== "incomplete"
        ? current.modified.reviewDigest : current.id} item={current} busy={busy} problem={problem}
        close={() => setDialog(null)} retry={() => void retryModified(current.id)}
        confirm={(reviewDigest) => void run(() => actions.confirmModified(current.id, reviewDigest), current.id)} />}
    {current && (dialog === "remove" || dialog === "rollback") && <PfModal title={dialog === "remove" ? t.removeTitle : t.rollbackTitle}
      subtitle={dialog === "remove" ? t.removeHint : t.rollbackHint} busy={busy} close={() => setDialog(null)}
      footer={<><span className="pf-fill" /><Btn disabled={busy} onClick={() => setDialog(null)}>{t.cancel}</Btn>
        <Btn variant={dialog === "remove" ? "danger" : "primary"} disabled={busy} onClick={() => void run(() => actions[dialog](current.id))}>
          {dialog === "remove" ? t.removeConfirm : t.rollbackConfirm}
        </Btn></>}>
      <p>{current.manifest.name} · <code>{current.version}</code></p>
      {error}
    </PfModal>}
  </div>;
}
