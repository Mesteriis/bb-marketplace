import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ExtensionInspection, ExtensionSource, InstalledExtension } from "../core/wire/rpc.ts";
import { extensionProblem, type ExtensionActions } from "./extension-actions.ts";
import { Btn, Field, Notice, PfModal } from "./profile-ui.tsx";
import { extensionText as t } from "./strings.ts";

const kinds = ["dir", "archive", "git"] as const;
const reviewLifetime = 10 * 60 * 1000;
type Inspection = Extract<ExtensionInspection, { status: "ready" }>;
type Flow =
  | { kind: "input" | "expired" }
  | { kind: "review"; inspection: Inspection; deadline: number }
  | { kind: "refused"; message: string; inspection?: Extract<ExtensionInspection, { status: "refused" }> }
  | { kind: "success"; item: InstalledExtension };

function InspectionDetails({ inspection }: { inspection: ExtensionInspection }) {
  const { manifest, permissions, contributes, platform, apiCompatible } = inspection;
  const contributions = [
    ...(contributes?.viewers ?? []).map((viewer) => `${t.viewer} · ${viewer.title} · ${t.priority} ${viewer.priority}`),
    ...(contributes?.providers ?? []).map((provider) => `${t.provider} · ${provider.kind}`),
  ];
  return <dl className="cm-ext-facts">
    {manifest && <>
      <dt>{t.package}</dt><dd>{manifest.name} · <code>{manifest.id}</code></dd>
      <dt>{t.version}</dt><dd><code>{manifest.version}</code></dd>
      <dt>{t.api}</dt><dd><code>{manifest.api}</code> · {apiCompatible ? t.compatible : t.states.incompatible}</dd>
    </>}
    {platform && <><dt>{t.platform}</dt><dd><code>{platform.platform}-{platform.arch}</code></dd></>}
    {contributes && <><dt>{t.contribution}</dt><dd>{contributions.length ? contributions.map((line) => <span key={line}>{line}</span>) : t.noContribution}</dd></>}
    {permissions && <><dt>{t.rights}</dt><dd>{permissions.length ? permissions.map((permission) => t.permissions[permission]).join(", ") : t.none}</dd></>}
  </dl>;
}

export function ExtensionSourceDialog({ target: initialTarget, actions, onInstalled, close }: {
  target?: InstalledExtension;
  actions: Pick<ExtensionActions, "inspectSource" | "install" | "update">;
  onInstalled(item: InstalledExtension): Promise<void>;
  close(): void;
}) {
  const target = useRef(initialTarget).current;
  const original = target?.source;
  const [kind, setKind] = useState<ExtensionSource["kind"]>(original?.kind ?? "dir");
  const [locations, setLocations] = useState({
    dir: original?.kind === "dir" ? original.path : "",
    archive: original?.kind === "archive" ? original.path : "",
    git: original?.kind === "git" ? original.url : "",
  });
  const [ref, setRef] = useState(original?.kind === "git" ? original.ref : "");
  const [busy, setBusy] = useState(false);
  const [flow, setFlow] = useState<Flow>({ kind: "input" });
  const formId = useId();
  const field = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (flow.kind === "input") field.current?.focus();
    else panel.current?.focus();
  }, [kind, flow.kind]);
  useEffect(() => {
    if (flow.kind !== "review" || busy) return;
    const timer = window.setTimeout(() => setFlow({ kind: "expired" }), Math.max(0, flow.deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [flow, busy]);

  const location = locations[kind].trim();
  const gitRef = ref.trim();
  const canInspect = location.length > 0 && (kind !== "git" || gitRef.length > 0);

  async function inspect() {
    if (busy || !canInspect) return;
    const source: ExtensionSource = kind === "git" ? { kind, url: location, ref: gitRef } : { kind, path: location };
    setBusy(true);
    try {
      const inspection = await actions.inspectSource(source);
      if (inspection.status === "refused") {
        const platform = inspection.platform;
        const message = platform && !platform.available
          ? t.refusedPlatform(`${platform.platform}-${platform.arch}`) : extensionProblem(inspection.refusal);
        setFlow({ kind: "refused", message, inspection });
      } else if (target && target.id !== inspection.manifest.id) {
        setFlow({ kind: "refused", message: t.wrongUpdateId(target.id) });
      } else {
        setFlow({ kind: "review", inspection, deadline: Date.now() + reviewLifetime });
      }
    } catch (error) {
      setFlow({ kind: "refused", message: extensionProblem(error) });
    } finally {
      setBusy(false);
    }
  }

  async function publish() {
    if (flow.kind !== "review" || busy) return;
    if (Date.now() >= flow.deadline) {
      setFlow({ kind: "expired" });
      return;
    }
    setBusy(true);
    try {
      const { token } = flow.inspection;
      const item = await (target ? actions.update(target.id, token) : actions.install(token));
      setFlow({ kind: "success", item });
      await onInstalled(item);
    } catch (error) {
      const message = extensionProblem(error);
      setFlow(message === t.inspectionExpired ? { kind: "expired" } : { kind: "refused", message });
    } finally {
      setBusy(false);
    }
  }

  return <PfModal title={target ? t.updateTitle : t.installTitle} icon="Folder" subtitle={flow.kind === "input" ? t.sourceIntro : t.checkedPackage}
    close={close} busy={busy} wide footer={<><span className="pf-fill" />
      {flow.kind === "input" && <>
        <Btn onClick={close} disabled={busy}>{t.cancel}</Btn>
        <Btn variant="primary" type="submit" form={formId} disabled={busy || !canInspect}>{busy ? t.inspecting : t.inspect}</Btn>
      </>}
      {flow.kind === "refused" && <Btn variant="primary" onClick={() => setFlow({ kind: "input" })}>{t.editSource}</Btn>}
      {flow.kind === "expired" && <>
        <Btn onClick={close} disabled={busy}>{t.cancel}</Btn>
        <Btn variant="primary" disabled={busy} onClick={() => void inspect()}>{busy ? t.inspecting : t.inspectAgain}</Btn>
      </>}
      {flow.kind === "review" && <>
        <Btn onClick={close} disabled={busy}>{t.cancel}</Btn>
        <Btn variant="primary" disabled={busy} onClick={() => void publish()}>
          {busy ? t.publishing : target ? t.updateConfirm : t.installConfirm}
        </Btn>
      </>}
      {flow.kind === "success" && <Btn variant="primary" disabled={busy} onClick={close}>{t.done}</Btn>}
    </>}>
    {flow.kind === "input" ? <>
      <div className="cm-ext-source-tabs" role="group" aria-label={t.packageSource}>
        {kinds.map((value) => <Btn key={value} variant="ghost" aria-pressed={kind === value}
          onClick={() => setKind(value)} disabled={busy}>{t.sources[value]}</Btn>)}
      </div>
      <form id={formId} className="cm-ext-source-form" onSubmit={(event) => { event.preventDefault(); void inspect(); }}>
        <Field label={t.sourceLabels[kind]} hint={kind === "archive" ? t.archiveHint : undefined}>
          {(id, describedBy) => <input ref={field} type={kind === "git" ? "url" : "text"} id={id} aria-describedby={describedBy}
            required maxLength={4096} disabled={busy} value={locations[kind]}
            onChange={(event) => setLocations({ ...locations, [kind]: event.currentTarget.value })} />}
        </Field>
        {kind === "git" && <Field label={t.ref} hint={t.refHint}>
          {(id, describedBy) => <input id={id} aria-describedby={describedBy} required maxLength={1024} disabled={busy}
            value={ref} onChange={(event) => setRef(event.currentTarget.value)} />}
        </Field>}
      </form>
    </> : <div ref={panel} tabIndex={-1} className="cm-ext-inspection">
      {flow.kind === "refused" && <>
        <Notice tone="bad" icon="CircleX" title={t.rejected}>{flow.message}</Notice>
        {flow.inspection?.manifest && <InspectionDetails inspection={flow.inspection} />}
        <details className="cm-ext-refusals">
          <summary tabIndex={0}>{t.otherRefusals}</summary>
          <table>
            <thead><tr><th>{t.refusalCheck}</th><th>{t.refusalMessage}</th></tr></thead>
            <tbody>{Object.entries(t.refusalLabels).map(([key, label]) =>
              <tr key={key}><td>{label}</td><td>{t.refusals[key as keyof typeof t.refusals]}</td></tr>)}</tbody>
          </table>
        </details>
      </>}
      {flow.kind === "review" && <>
        <Notice tone="ok" icon="Check" title={t.checksPassed}>{t.packageReady}</Notice>
        <InspectionDetails inspection={flow.inspection} />
        <Notice tone="warn" icon="AlertTriangle" title={t.trust}>{t.trustDetail}</Notice>
      </>}
      {flow.kind === "expired" && <Notice tone="warn" icon="AlertTriangle" title={t.inspectionExpired} />}
      {flow.kind === "success" && <div role="status">
        <Notice tone="ok" icon="Check" title={target ? t.updatedTitle : t.installedTitle}>
          {target ? t.updatedHint(flow.item.version, target.version)
            : flow.item.state === "incompatible" ? t.installedIncompatible : t.installedHint}
        </Notice>
      </div>}
    </div>}
  </PfModal>;
}
