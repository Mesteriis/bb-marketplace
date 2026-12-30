// «Диагностика» (P4-14 (9)): six blocks in the order of the sheet over one read of `view.diagnostics`.
import { useEffect } from "react";
import { StorageSizeRows } from "../owner/storage-size-rows.tsx";
import { useConfirmFree } from "../owner/confirm-mode.ts";
import type { NodePort, ProjectsPort, RosterPort, S1Port, SafetyPort } from "../ports.ts";
import { DispatcherNotice } from "./dispatcher-notice.tsx";
import { EnvironmentBlock } from "./environment-block.tsx";
import { HoldPart } from "./hold-part.tsx";
import { NodeBlock } from "./node-block.tsx";
import { OwnerBlock } from "./owner-block.tsx";
import { RegistrationBlock } from "./registration-block.tsx";
import { StartBlock } from "./start-block.tsx";
import { diagT, fieldsOf, type DiagTranslator, type Fields } from "./text.ts";

const STYLE = `
[data-part="diagnostics"] { display: flex; flex-wrap: wrap; align-items: flex-start; align-content: flex-start; gap: 8px; height: 100%; overflow: auto; font-size: 13px; color: var(--foreground); overflow-wrap: anywhere; }
[data-part="diagnostics"] > p { flex-basis: 100%; margin: 0; }
[data-part="diagnostics"] > section { box-sizing: border-box; flex: 1 1 260px; min-width: 0; padding: 8px 12px; border: 1px solid var(--border); border-radius: 8px; }
[data-part="diagnostics"] h3 { margin: 0 0 6px; font-size: 14px; }
[data-part="diagnostics"] h4 { margin: 6px 0 2px; font-size: 13px; }
[data-part="diagnostics"] section p { margin: 2px 0; }
[data-part="diagnostics"] ul { margin: 2px 0; padding-left: 18px; }
[data-part="diagnostics"] [data-part="muted"] { color: var(--muted-foreground); }
[data-part="diagnostics"] [data-part="accepted"], [data-part="diagnostics"] [role="alert"] { font-weight: 600; color: var(--destructive, currentColor); }
[data-part="diagnostics"] [data-part="buttons"] { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
[data-part="diagnostics"] button, [data-part="diagnostics"] summary { min-height: 28px; font: inherit; color: inherit; background: transparent; border: 1px solid var(--border); border-radius: 4px; padding: 2px 8px; }
[data-part="diagnostics"] summary { cursor: pointer; border-style: dashed; }
[data-part="diagnostics"] button[aria-disabled="true"], [data-part="diagnostics"] button:disabled { opacity: 0.5; }
[data-part="diagnostics"] :focus-visible { outline: 2px solid var(--ring, currentColor); outline-offset: 1px; }
/* Fixed to the screen: opened from a long section they would otherwise start scrolled to their buttons (280x500). */
[data-part="diagnostics"] [data-part="window"] { position: fixed; top: 8px; right: 8px; z-index: 50; width: min(420px, calc(100vw - 16px)); margin: 0; }
[data-part="diagnostics"] [data-part="window"] [role="dialog"] { max-height: calc(100vh - 16px); overflow: auto; }
[data-part="diagnostics"] [data-part="window"] label { display: flex; align-items: baseline; gap: 6px; padding: 3px 0; }
[data-part="diagnostics"] [data-part="window"] input[type="checkbox"] { flex: none; width: auto; min-height: 0; margin: 0; padding: 0; }
`;

export interface DiagnosticsRead {
  readonly data?: unknown;
  readonly failed: boolean;
  readonly load: () => void;
}

export interface DiagnosticsProps {
  readonly read: DiagnosticsRead;
  readonly header: S1Port;
  readonly safety: SafetyPort;
  readonly roster: Pick<RosterPort, "agents">;
  readonly node: NodePort;
  readonly projects?: Pick<ProjectsPort, "list"> | undefined;
  readonly timeZone?: string;
  readonly t?: DiagTranslator;
}

function Blocks({ t, data, value, header, safety, roster, node, projects, timeZone }: Omit<DiagnosticsProps, "read" | "t"> & { readonly t: DiagTranslator; readonly data: unknown; readonly value: Fields }) {
  const unasked = useConfirmFree();
  return (
    <>
      <StartBlock t={t} start={value["start"]} />
      <DispatcherNotice diagnostics={data} />
      <StorageSizeRows sizes={value["sizes"]} />
      <RegistrationBlock t={t} pairs={value["pairs"]} />
      <HoldPart t={t} diagnostics={data} port={header} safety={safety} roster={roster} projects={projects} />
      <NodeBlock t={t} node={value["node"]} owner={value["owner"]} ownerProofEnabled={value["ownerProofEnabled"]} port={node} unasked={unasked} />
      {/* Without rituals the owner has no key and no switch of operations: nothing to say of them (D1181). */}
      {unasked ? null : <OwnerBlock t={t} owner={value["owner"]} open={value["ownerProofEnabled"]} />}
      <EnvironmentBlock t={t} environment={value["environment"]} pending={value["environmentPending"]} timeZone={timeZone} />
    </>
  );
}

const REREAD_MS = 2_000;

/** The start, the identity of the node and the check of the environment end without a command: nothing else re-reads them. */
function unsettled(value: Fields | null): boolean {
  if (value === null) return false;
  return value["environmentPending"] === true || fieldsOf(value["node"])?.["identity"] === "pending" || fieldsOf(value["start"])?.["outcome"] === "starting";
}

function useReread({ data, load }: DiagnosticsRead): void {
  useEffect(() => {
    if (!unsettled(fieldsOf(data))) return undefined;
    const timer = setTimeout(load, REREAD_MS);
    return () => clearTimeout(timer);
  }, [data, load]);
}

export function DiagnosticsSection({ read, t = diagT, ...ports }: DiagnosticsProps) {
  useReread(read);
  const value = fieldsOf(read.data);
  const retry = <button type="button" onClick={read.load}>{t("common.retry")}</button>;
  return (
    <div data-part="diagnostics">
      <style>{STYLE}</style>
      {value === null
        ? read.failed || read.data !== undefined ? <p role="alert">{t("diag.unread")} {retry}</p> : <p role="status">{t("common.loading")}</p>
        : read.failed ? <p role="alert">{t("diag.stale")} {retry}</p> : null}
      {value === null ? null : <Blocks t={t} data={read.data} value={value} {...ports} />}
    </div>
  );
}
