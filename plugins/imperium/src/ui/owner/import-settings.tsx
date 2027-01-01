import { useState } from "react";
import type { ImportPage, ImportPreview, ImportRow, RequestSnapshot, TransferResult } from "../../core/domain/request-transfer.ts";
import { t } from "../i18n/translator.ts";
import type { ImportPort } from "../rpc/import-port.ts";
import { ImportedRequest } from "./imported-request.tsx";

type Shown = { readonly token: string; readonly preview: ImportPreview };
const MARK: Record<ImportRow["status"], Parameters<typeof t>[0]> = {
  new: "backup.history.new", live: "backup.history.live", present: "backup.history.present", conflict: "backup.history.conflict",
};

function Preview({ shown, disabled, more, apply }: {
  shown: Shown; disabled: boolean; more: (offset: number) => void; apply: () => void;
}) {
  const { totals, rows, next } = shown.preview;
  return <section aria-label={t("backup.history.preview")}>
    <p>{t("backup.history.counts", { n: totals.new, p: totals.present, c: totals.conflict })}</p>
    <ul>{rows.map(({ id, title, status }) => <li key={id}>{title} · {t(MARK[status])}</li>)}</ul>
    {next !== undefined && <button type="button" disabled={disabled} onClick={() => more(next)}>{t("backup.history.more")}</button>}
    <button type="button" disabled={disabled || totals.conflict > 0} onClick={apply}>{t("backup.history.apply")}</button>
  </section>;
}

export function ImportSettings({ port }: { port: ImportPort }) {
  const [shown, show] = useState<Shown>();
  const [page, setPage] = useState<ImportPage>();
  const [selected, select] = useState<RequestSnapshot>();
  const [deleting, confirmDelete] = useState(false);
  const [status, setStatus] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async <T,>(read: () => Promise<TransferResult<T>>, accept: (value: T) => void) => {
    setBusy(true);
    setProblem("");
    setStatus("");
    try {
      const answer = await read();
      if (answer.ok) accept(answer.value);
      else setProblem(answer.error.message);
    } catch {
      setProblem(t("backup.history.unavailable"));
    } finally {
      setBusy(false);
    }
  };
  const filed = (file: File) => {
    show(undefined);
    void run(() => port.upload(file), show);
  };
  const open = () => void run(() => port.list(), setPage);
  const more = (after: string) => void run(() => port.list(after), (next) => {
    setPage((old) => ({ requests: [...(old?.requests ?? []), ...next.requests], next: next.next }));
  });
  const remove = (id: string) => void run(() => port.remove(id), () => {
    confirmDelete(false);
    select(undefined);
    setPage((old) => old && { ...old, requests: old.requests.filter((one) => one.id !== id) });
  });
  const apply = (one: Shown) => void run(async () => {
    const result = await port.apply(one.token, one.preview.sha256);
    if (!result.ok && result.error.code === "import_preview_changed") {
      const updated = await port.preview(one.token);
      if (updated.ok) show({ token: one.token, preview: updated.value });
    }
    return result;
  }, ({ imported, skipped }) => {
    show(undefined);
    setStatus(t("backup.history.added", { imported, skipped }));
    void port.list().then((answer) => { if (answer.ok) setPage(answer.value); }, () => setProblem(t("backup.history.unavailable")));
  });
  return <section data-part="confirmation">
    <label>{t("backup.history.import")} <input type="file" accept=".json,application/json" disabled={busy}
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) filed(file);
      }} /></label>
    {shown && <Preview shown={shown} disabled={busy} more={(offset) => void run(() => port.preview(shown.token, offset),
      (preview) => show({ token: shown.token, preview }))} apply={() => apply(shown)} />}
    <button type="button" disabled={busy} onClick={open}>{t("backup.history.title")}</button>
    {page && <ul>{page.requests.map(({ id, title }) => <li key={id}>
      <button type="button" disabled={busy} onClick={() => { confirmDelete(false); void run(() => port.read(id), select); }}>{title}</button>
    </li>)}</ul>}
    {page?.next && <button type="button" disabled={busy} onClick={() => more(page.next!)}>{t("backup.history.more")}</button>}
    {selected && <>
      <ImportedRequest key={selected.request.id} data={selected} liveShot={port.liveShot} />
      {deleting ? <div data-part="confirm-buttons">
        <button type="button" disabled={busy} onClick={() => remove(selected.request.id)}>{t("backup.history.confirm_delete")}</button>
        <button type="button" disabled={busy} onClick={() => confirmDelete(false)}>{t("common.cancel")}</button>
      </div> : <button type="button" disabled={busy} onClick={() => confirmDelete(true)}>{t("backup.history.delete")}</button>}
    </>}
    {status && <p role="status">{status}</p>}
    {busy && <p role="status">{t("common.loading")}</p>}
    {problem && <p role="alert">{problem}</p>}
  </section>;
}
