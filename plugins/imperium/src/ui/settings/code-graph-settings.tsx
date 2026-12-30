import { useEffect, useId, useRef, useState } from "react";
import type { CodeGraphChange, CodeGraphSettingsData, CodeGraphSettingsPort, GraphBuilderDetails } from "../code-graph.ts";
import { graphBuilderState } from "../projects/code-graph-view.tsx";
import { projectsT as t } from "../projects/server-badge.tsx";

const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "short" });
const bytes = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const styles = `
.code-graph-settings { display:grid; gap:12px; min-width:0; overflow-wrap:anywhere; }
.code-graph-settings h3,.code-graph-settings h4,.code-graph-settings p { margin:0; }
.code-graph-builder { display:grid; gap:6px; border:1px solid var(--border); border-radius:12px; padding:12px 14px; }
.code-graph-builder p { color:var(--muted-foreground); }
.code-graph-builder button { min-height:32px; }
.code-graph-builder [data-graph-actions] { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
.code-graph-builder label { display:inline-flex; align-items:center; gap:6px; }
.code-graph-builder a { color:inherit; }
`;

function releaseUrl(text: string): string | undefined {
  try {
    const url = new URL(text);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function Builder({ item, editable, pending, confirming, confirm, send }: {
  item: GraphBuilderDetails; editable: boolean; pending: boolean; confirming: boolean;
  confirm(id: string | undefined): void; send(change: CodeGraphChange): void;
}) {
  const { id, name, version, state, license, enabled, builtAt } = item;
  const url = releaseUrl(item.url);
  const installed = item.installed ?? state !== "not_installed";
  const waiting = pending || state === "building" || state === "queued";
  return <article className="code-graph-builder">
    <h4>{name}</h4>
    <p>{t("projects.graph.release", { version, license })}{url && <> · <a href={url} target="_blank" rel="noreferrer">{t("projects.graph.source")}</a></>}</p>
    <p>{graphBuilderState(item)}{item.reason && ` · ${item.reason}`}</p>
    {(builtAt !== undefined || item.bytes !== undefined) && <p>
      {builtAt !== undefined && t("projects.graph.builtAt", { date: date.format(builtAt) })}
      {builtAt !== undefined && item.bytes !== undefined && " · "}
      {item.bytes !== undefined && t("projects.graph.size", { size: bytes.format(item.bytes / 1024) })}
    </p>}
    <div data-graph-actions="">
      <label><input type="checkbox" checked={enabled} disabled={!editable || !installed || waiting}
        aria-label={t("projects.graph.enabledNamed", { name })} onChange={event => send({ kind: "enable", builderId: id, enabled: event.currentTarget.checked })}/>
        {t("projects.graph.enabled")}</label>
      {editable && (installed
        ? <button type="button" disabled={waiting || !enabled} onClick={() => send({ kind: "rebuild", builderId: id })}>{t("projects.graph.rebuild")}</button>
        : <button type="button" disabled={waiting || confirming || !url} onClick={() => confirm(id)}>{t("projects.graph.install")}</button>)}
    </div>
    {editable && confirming && !installed && <>
      <p>{t("projects.graph.installConsent", { name })} <code>{url}</code></p>
      <div data-graph-actions="">
        <button type="button" disabled={waiting} onClick={() => send({ kind: "install", builderId: id, approved: true })}>{t("projects.graph.confirmInstall")}</button>
        <button type="button" disabled={waiting} onClick={() => confirm(undefined)}>{t("projects.map.cancel")}</button>
      </div>
    </>}
  </article>;
}

export function CodeGraphSettings({ projectId, port, changed }: {
  projectId: string; port: CodeGraphSettingsPort; changed?: () => void;
}) {
  return <ProjectGraphSettings key={projectId} {...{ projectId, port }} {...(changed ? { changed } : {})}/>;
}

function ProjectGraphSettings({ projectId, port, changed }: {
  projectId: string; port: CodeGraphSettingsPort; changed?: () => void;
}) {
  const title = useId();
  const [snapshot, show] = useState<{ value: CodeGraphSettingsData; revision: number }>();
  const [failed, failRead] = useState(false);
  const [revision, reload] = useState(0);
  const [confirming, confirm] = useState<string>();
  const [pending, setPending] = useState(false);
  const [failedWrite, failWrite] = useState(false);
  const inFlight = useRef(false);
  const request = useRef(0);
  const current = snapshot?.value;
  useEffect(() => {
    const mine = ++request.current;
    void Promise.resolve().then(() => port.read(projectId)).then(value => {
      if (request.current === mine) { show({ value, revision }); failRead(false); }
    }).catch(() => { if (request.current === mine) failRead(true); });
    return () => { request.current++; };
  }, [port, projectId, revision]);

  useEffect(() => {
    if (pending || failed || snapshot?.revision !== revision || !current?.builders.some(({ state }) => state === "building" || state === "queued")) return;
    const timer = setTimeout(() => reload(value => value + 1), 3000);
    return () => clearTimeout(timer);
  }, [current, pending, failed, snapshot, revision]);

  async function send(change: CodeGraphChange) {
    if (inFlight.current || !current?.editable) return;
    inFlight.current = true;
    const mine = ++request.current;
    setPending(true);
    failWrite(false);
    try {
      const value = await port.change(projectId, change);
      if (request.current !== mine) return;
      show({ value, revision });
      failRead(false);
      confirm(undefined);
      changed?.();
    } catch {
      if (request.current === mine) failWrite(true);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  return <section className="code-graph-settings" aria-labelledby={title} aria-busy={pending}>
    <style>{styles}</style>
    <h3 id={title}>{t("projects.graph.settings")}</h3>
    {failed && <div role="alert">{t("projects.graph.readFailed")} <button type="button" disabled={pending}
      onClick={() => reload(value => value + 1)}>{t("projects.map.retry")}</button></div>}
    {failedWrite && <p role="alert">{t("projects.graph.writeFailed")}</p>}
    {current === undefined ? !failed && <p role="status">{t("common.loading")}</p>
      : current.builders.length === 0 ? <p>{t("projects.graph.state.empty")}</p>
      : current.builders.map(item => <Builder key={item.id} item={item} editable={current.editable} pending={pending}
        confirming={confirming === item.id} confirm={confirm} send={change => void send(change)}/>)}
  </section>;
}
