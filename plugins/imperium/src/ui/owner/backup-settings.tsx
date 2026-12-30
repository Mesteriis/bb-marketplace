import { useEffect, useState } from "react";
import { StorageSizeRows } from "./storage-size-rows.tsx";
import { ImportSettings } from "./import-settings.tsx";
import { ExportSettings } from "./export-settings.tsx";
import { t } from "../i18n/translator.ts";
import type { BackupAnswer, BackupList, BackupPort } from "../rpc/backup-port.ts";

const date = (at: number) => new Date(at).toLocaleString("ru-RU");

type Problem = Extract<BackupAnswer, { ok: false }>;
const message = (answer: Problem) => answer.error?.message ?? t("backup.settings.unavailable");

export function BackupSettings({ port, group }: { port: BackupPort; group?: string }) {
  const [list, setList] = useState<BackupList>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [show, showCopies] = useState(false);
  const [status, setStatus] = useState("");

  const read = async () => {
    const answer = await port.list();
    if (!answer.ok) setProblem(message(answer));
    else setList(answer.value);
  };
  useEffect(() => { void read().catch(() => setProblem(t("backup.settings.unavailable"))); }, [port]);

  const act = async (action: () => Promise<BackupAnswer>, done: string) => {
    setBusy(true);
    setProblem("");
    setStatus("");
    try {
      const answer = await action();
      if (answer.ok) setStatus(answer.value?.warning ?? done);
      else setProblem(message(answer));
      await read();
    } catch {
      setProblem(t("backup.settings.unavailable"));
    } finally {
      setBusy(false);
    }
  };
  const last = list?.copies.find((copy) => !copy.damaged);
  return <details name={group}>
    <summary>{t("backup.settings.title")}</summary>
    {list && <section data-part="confirmation">
      <p>{last ? t("backup.settings.last", { when: date(last.at) }) : t("backup.settings.empty")}</p>
      {list.startupIssue && <p role="status">{list.startupIssue}</p>}
      <StorageSizeRows sizes={list.sizes} />
      <p style={{ overflowWrap: "anywhere" }}>{list.path}</p>
      <div data-part="confirm-buttons">
        <button type="button" disabled={busy} onClick={() => void act(port.make, t("backup.settings.made"))}>{t("backup.settings.make")}</button>
        <button type="button" disabled={busy || list.copies.length === 0} aria-expanded={show} onClick={() => showCopies(!show)}>{t("backup.settings.restore")}</button>
      </div>
      {show && <ul>{list.copies.map((copy) => <li key={copy.name}>
        <span>{date(copy.at)} </span>
        {copy.compatible
          ? <button type="button" disabled={busy} onClick={() => void act(() => port.restore(copy.name), t("backup.settings.restored"))}>{t("backup.settings.pick")}</button>
          : <small>{t(copy.damaged ? "backup.settings.damaged" : "backup.settings.incompatible")}</small>}
      </li>)}</ul>}
    </section>}
    {port.transfer && <ExportSettings port={port.transfer} />}
    {port.importer && <ImportSettings port={port.importer} />}
    {busy && <p role="status">{t("common.loading")}</p>}
    {status && <p role="status">{status}</p>}
    {problem && <p role="alert">{problem}</p>}
  </details>;
}
