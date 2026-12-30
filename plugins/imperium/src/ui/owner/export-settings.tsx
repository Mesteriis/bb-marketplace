import { projectsT } from "../projects/server-badge.tsx";
import { useState } from "react";
import { previewTransferStrings } from "../../core/domain/transfer-strings.ts";
import type { ExportChoices, ExportSkip, ExportTarget, ProjectMapOmission, TransferResult } from "../../core/domain/request-transfer.ts";
import { t } from "../i18n/translator.ts";

export interface ExportPort {
  list(): Promise<TransferResult<ExportChoices>>;
  make(target: ExportTarget): Promise<TransferResult<{ readonly name: string; readonly content: string; readonly skipped?: readonly ExportSkip[]; readonly projectMapOmitted?: ProjectMapOmission }>>;
  download(name: string, content: string): Promise<boolean>;
}

const PAGE = 80;

function Contents({ texts, skipped }: { texts: readonly string[]; skipped: readonly ExportSkip[] }) {
  const [offset, setOffset] = useState(0);
  return <>
    <p>{t("backup.transfer.contents", { n: texts.length })}</p>
    {skipped.length > 0 && <ul>{skipped.map(({ id, title, reason }) => <li key={id}>{title} · {reason}</li>)}</ul>}
    <details>
      <summary>{t("backup.transfer.texts")}</summary>
      <ol start={offset + 1}>{texts.slice(offset, offset + PAGE).map((text, i) => <li key={offset + i} className="ip-question-text">{text}</li>)}</ol>
      {offset > 0 && <button type="button" onClick={() => setOffset(offset - PAGE)}>{t("backup.transfer.previous")}</button>}
      {offset + PAGE < texts.length && <button type="button" onClick={() => setOffset(offset + PAGE)}>{t("backup.history.more")}</button>}
    </details>
  </>;
}

export function ExportSettings({ port }: { port: ExportPort }) {
  const [choices, setChoices] = useState<ExportChoices>();
  const [selected, select] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [prepared, prepare] = useState<{ name: string; content: string; texts: string[]; skipped: readonly ExportSkip[]; projectMapOmitted?: ProjectMapOmission }>();
  const items = choices && [
    ...choices.requests.map(({ id, title }) => ({ target: { scope: "request" as const, id }, title })),
    ...choices.projects.map(({ id, title }) => ({ target: { scope: "project" as const, id }, title: t("backup.transfer.project", { title }) })),
  ];
  const chosen = items?.find(({ target }) => `${target.scope}:${target.id}` === selected);
  const operate = async (action: () => Promise<void>) => {
    setBusy(true);
    setProblem("");
    try {
      await action();
    } catch {
      setProblem(t("backup.transfer.unavailable"));
    } finally {
      setBusy(false);
    }
  };
  const open = () => operate(async () => {
    const reply = await port.list();
    if (reply.ok) setChoices(reply.value);
    else setProblem(reply.error.message);
  });
  const preview = (target: ExportTarget) => operate(async () => {
    prepare(undefined);
    const reply = await port.make(target);
    if (!reply.ok) setProblem(reply.error.message);
    else prepare({ ...reply.value, skipped: reply.value.skipped ?? [], texts: previewTransferStrings(JSON.parse(reply.value.content)) });
  });
  const download = (file: NonNullable<typeof prepared>) => operate(async () => {
    if (!await port.download(file.name, file.content)) setProblem(t("backup.transfer.unavailable"));
  });
  return <section data-part="confirmation">
    <button type="button" disabled={busy} onClick={() => void open()}>{t("backup.transfer.export")}</button>
    {items && <>
      <select aria-label={t("backup.transfer.target")} value={selected} onChange={(event) => { select(event.target.value); prepare(undefined); }} disabled={busy}>
        <option value="">{t("backup.transfer.target")}</option>
        {items.map(({ target, title }) => {
          const key = `${target.scope}:${target.id}`;
          return <option key={key} value={key}>{title}</option>;
        })}
      </select>
      <button type="button" disabled={busy || !chosen} onClick={() => chosen && void preview(chosen.target)}>{t("backup.transfer.preview")}</button>
      {prepared && <>
        {prepared.projectMapOmitted && <p role="status">{projectsT(prepared.projectMapOmitted === "too_large"
          ? "projects.map.exportTooLarge" : "projects.map.exportUnavailable")}</p>}
        <Contents key={prepared.name} texts={prepared.texts} skipped={prepared.skipped} />
        <button type="button" disabled={busy} onClick={() => void download(prepared)}>{t("backup.transfer.download")}</button>
      </>}
    </>}
    {busy && <p role="status">{t("common.loading")}</p>}
    {problem && <p role="alert">{problem}</p>}
  </section>;
}
