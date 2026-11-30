import { useState } from "react";
import type { InstalledExtension } from "../core/wire/rpc.ts";
import { Btn, Notice, PfModal } from "./profile-ui.tsx";
import { extensionText as t } from "./strings.ts";

export function ExtensionModifiedDialog({ item, busy, problem, close, retry, confirm }: {
  item: InstalledExtension;
  busy: boolean;
  problem?: string;
  close(): void;
  retry(): void;
  confirm(reviewDigest: string): void;
}) {
  const [accepted, setAccepted] = useState(false);
  const report = item.modified;
  const digest = report && report.status !== "incomplete" ? report.reviewDigest : undefined;

  return <PfModal title={t.modifiedTitle} icon="ShieldAlert" wide busy={busy}
    subtitle={<>{item.manifest.name} · <code>{item.id}</code> · {item.version}</>}
    close={close} footer={<><span className="pf-fill" /><Btn disabled={busy} onClick={close}>{t.cancel}</Btn>
      {digest === undefined
        ? <Btn variant="primary" disabled={busy} onClick={retry}>{t.retry}</Btn>
        : <Btn variant="primary" disabled={busy || !accepted} onClick={() => confirm(digest)}>{t.confirmChanges}</Btn>}
    </>}>
    {problem && <Notice tone="bad" icon="AlertTriangle" title={problem} />}
    {report?.status === "differences" && <>
      <Notice tone="warn" icon="AlertTriangle" title={t.mismatch}>{t.modifiedHint}</Notice>
      <ul className="cm-ext-changes">
        {report.files.map((file) => <li key={file.path}>
          <strong><code>{file.path}</code></strong><span className="pf-hint"> · {t.fileChange[file.kind]}</span>
          <dl className="cm-ext-facts">
            <dt>{t.expectedHash}</dt><dd><code>{file.expected ?? "—"}</code></dd>
            <dt>{t.actualHash}</dt><dd><code>{file.actual ?? "—"}</code></dd>
          </dl>
        </li>)}
      </ul>
      {report.remaining > 0 && <p>{t.moreChanges(report.remaining)}</p>}
    </>}
    {report?.status === "matches_after_change" && <Notice tone="warn" icon="ShieldAlert" title={t.matchesAfterChange}>{t.matchesHint}</Notice>}
    {report?.status === "incomplete" && <Notice tone="warn" icon="AlertTriangle" title={t.reviewIncomplete}>{t.reviewIncompleteReason[report.reason]}</Notice>}
    {!report && <Notice tone="warn" icon="AlertTriangle" title={t.reviewIncomplete}>{t.reviewUnavailable}</Notice>}
    {digest !== undefined && <>
      <p>{t.hashTrust}</p>
      <label className="cm-ext-confirm"><input type="checkbox" checked={accepted} disabled={busy}
        onChange={(event) => setAccepted(event.currentTarget.checked)} />{t.confirmTrust}</label>
    </>}
  </PfModal>;
}
