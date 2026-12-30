// «Узел»: what the server says about the own node, the admission of it and the check that nothing passes unsigned
// (P4-14 (9)(а), (б)). The verdict is only what the last read says, never the answer of a command.
import { useRef, useState, useSyncExternalStore } from "react";
import { DialogFrame } from "../board/dialog.tsx";
import { useConfirmFree } from "../owner/confirm-mode.ts";
import type { NodePort, NodeTarget } from "../ports.ts";
import type { ResultError } from "../../core/application/result.ts";
import { catalogueText, refusalReason } from "../refusal-text.ts";
import { safetyCommandsOf, type SafetyOutcome } from "../s1/safety-commands.ts";
import { SafetyReport } from "../s1/safety-report.tsx";
import { s1T } from "../s1/text.ts";
import { Block } from "./block.tsx";
import { fieldsOf, shown, type DiagTranslator, type Fields } from "./text.ts";

const IDENTITIES = ["ready", "pending", "key_missing", "failed"] as const;

function Facts({ t, node }: { readonly t: DiagTranslator; readonly node: Fields }) {
  const { nodeId, instanceUuid, identity, fingerprint, admission, admitted } = node;
  const known = IDENTITIES.find((one) => one === identity);
  // Without rituals the node admits itself: its key and its admission are nothing the owner compares or does (D1193).
  const unasked = useConfirmFree();
  const verdict = admitted === true ? t("diag.node.admitted") : admitted === false ? t("diag.node.notAdmitted") : t("diag.unknown");
  return (
    <>
      <p>{t("diag.node.id", { value: shown(t, nodeId) })}</p>
      <p>{t("diag.node.instance", { value: shown(t, instanceUuid) })}</p>
      <p>{t("diag.node.identity", { value: known === undefined ? t("diag.unknown") : t(`diag.identity.${known}`) })}</p>
      {unasked ? null : (
        <>
          <p>{t("diag.node.fingerprint", { value: shown(t, fingerprint) })}</p>
          <p>{t("diag.node.admission", { value: shown(t, admission) })}</p>
          <p>{t("diag.node.verdict", { value: verdict })}</p>
        </>
      )}
    </>
  );
}

/** A refusal of a right names its cause in `params.reason`: that is what the owner is told. */
function refusalOf(t: DiagTranslator, error: ResultError | undefined): string {
  const cause = error?.params["reason"];
  return (typeof cause === "string" ? catalogueText(t, `permission.reason.${cause}`) : undefined) ?? refusalReason(t, error, t("diag.unknown"));
}

/** The one refusal the check is for: the server asks the owner to confirm the command (D1093). */
const asksSignature = (error: ResultError | undefined): boolean => error?.code === "permission_denied" && error.params["reason"] === "approval_required";

/** What became of the unsigned command: only «sign it» is the expected end; `ok` stops the run; any other refusal proves nothing. */
function ProbeReport({ t, outcome }: { readonly t: DiagTranslator; readonly outcome: SafetyOutcome | undefined }) {
  if (outcome?.kind === "done") return <p role="alert" data-part="accepted">{t("diag.node.probeAccepted")}</p>;
  if (outcome?.kind !== "refused") return <SafetyReport t={s1T} outcome={outcome} />;
  const reason = refusalOf(t, outcome.error);
  return asksSignature(outcome.error)
    ? <p role="status">{t("diag.node.probeRefused", { reason })}</p>
    : <p role="alert" data-part="probe-failed">{t("diag.node.probeFailed", { reason })}</p>;
}

function AdmitReport({ t, outcome }: { readonly t: DiagTranslator; readonly outcome: SafetyOutcome | undefined }) {
  if (outcome?.kind !== "refused") return <SafetyReport t={s1T} outcome={outcome} />;
  if (outcome.error?.code === "already_admitted") return <p role="status">{t("diag.node.already")}</p>;
  return <p role="alert">{s1T("s1.refused", { reason: refusalOf(t, outcome.error) })}</p>;
}

/** The fingerprint the owner signs, shown once more to be compared with the sheet. */
function AdmitWindow({ t, target, onClose, onSign }: { readonly t: DiagTranslator; readonly target: NodeTarget; readonly onClose: () => void; readonly onSign: () => void }) {
  return (
    <DialogFrame title={t("diag.node.admit")} onClose={onClose}>
      <p>{t("diag.node.fingerprint", { value: target.fingerprint })}</p>
      <p>{t("diag.node.check")}</p>
      <div data-part="actions">
        <button type="button" data-part="cancel" onClick={onClose}>{t("common.cancel")}</button>
        <button type="button" onClick={onSign}>{t("diag.node.sign")}</button>
      </div>
    </DialogFrame>
  );
}

function Controls({ t, port, target, admit }: { readonly t: DiagTranslator; readonly port: NodePort; readonly target: NodeTarget | null; readonly admit: boolean }) {
  const commands = safetyCommandsOf(port);
  const { outcomes } = useSyncExternalStore(commands.subscribe, commands.state);
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const busy = (slot: string) => outcomes.get(slot)?.kind === "sending";
  const close = () => {
    setOpen(false);
    opener.current?.focus();
  };
  return (
    <>
      {target === null ? null : (
        <p data-part="buttons">
          <button type="button" aria-disabled={busy("probe")} onClick={() => { if (!busy("probe")) commands.send("probe", target, (id) => port.probeUnsigned(target, id)); }}>
            {t("diag.node.probe")}
          </button>
          {admit ? <button ref={opener} type="button" aria-disabled={busy("admit")} onClick={() => { if (!busy("admit")) setOpen(true); }}>{t("diag.node.admit")}</button> : null}
        </p>
      )}
      <ProbeReport t={t} outcome={outcomes.get("probe")} />
      <AdmitReport t={t} outcome={outcomes.get("admit")} />
      {open && admit && target !== null ? (
        <AdmitWindow t={t} target={target} onClose={close} onSign={() => {
          commands.send("admit", target, (id) => port.admit(target, id));
          close();
        }} />
      ) : null}
    </>
  );
}

export function NodeBlock({ t, node, owner, ownerProofEnabled, port, unasked }: {
  readonly t: DiagTranslator;
  readonly node: unknown;
  readonly owner: unknown;
  readonly ownerProofEnabled: unknown;
  readonly port: NodePort;
  /** The server asks no confirmation (D1181): it admits its own node, and there is no refusal to check. */
  readonly unasked: boolean;
}) {
  const facts = fieldsOf(node) ?? {};
  const { nodeId, fingerprint, admitted, identity } = facts;
  // No command before the owner is set up. While his operations are closed the server refuses a signed command with the same
  // code as an unsigned one, so the check would prove nothing: it waits for them too (D1111).
  const waiting = !unasked && fieldsOf(owner)?.["state"] === "configured" && admitted === false;
  const open = ownerProofEnabled === true;
  // Both checks send the node's own values: both must be known.
  const target = waiting && open && typeof nodeId === "string" && typeof fingerprint === "string" ? { nodeId, fingerprint } : null;
  return (
    <Block t={t} name="node" title={t("diag.block.node")} value={node}>
      <Facts t={t} node={facts} />
      {waiting && !open ? <p data-part="muted">{t("diag.node.closed")}</p> : null}
      <Controls t={t} port={port} target={target} admit={identity === "ready"} />
    </Block>
  );
}
