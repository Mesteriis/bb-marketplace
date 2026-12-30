import { useEffect, useState } from "react";
import { Decision } from "../kit/decision.tsx";
import { words as w } from "../i18n/ru/pipeline.ts";
import type { RequestDeletionPort, RequestDeletionRow, RequestDeletionQuery, RequestDeletionPreview } from "./port.ts";

const SINGLE = "Удалить заявку";
const MULTIPLE = "Удалить несколько…";
const REFUSALS: Readonly<Record<string, string>> = {
  cleanup_busy: "Идёт уборка заявки. Повторите удаление позже.",
  effect_unsettled: "Есть незавершённое внешнее действие. Повторите удаление после него.",
  attempt_alive: "Есть живая попытка. Дождитесь её остановки.",
  merge_pending: "Слияние ещё не завершено. Повторите удаление после него.",
  run_not_closed: "Заявка ещё не завершена. Её можно удалить после остановки или приёмки.",
  archive_rollback_failed: "Не удалось подтвердить возврат всех тредов из архива BB. Проверьте архив.",
  foreign_request_rows: "Есть записи, связанные с другой заявкой. Удаление отменено.",
  outcome_unknown: "Не удалось подтвердить результат удаления. Обновите список заявок.",
  thread_archive_pending: "Не удалось завершить архивацию тредов заявки. Часть тредов может уже быть в архиве BB. Удаление можно повторить.",
  request_changed: "Состав заявки изменился. Откройте подтверждение заново.",
  not_found: "Заявка недоступна.",
  permission_denied: "Удалить заявку может только владелец.",
};

function message(reason: unknown): string {
  return REFUSALS[reason instanceof Error ? reason.message : ""] ?? "Не удалось удалить заявку. Попробуйте ещё раз.";
}

type Props = { port: RequestDeletionPort; busy: boolean; done: () => void };
type DialogState = { preview?: RequestDeletionPreview; error?: string };

const dateFormat = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" });
const STATES: Readonly<Record<string, string>> = { done: "Принята", completed: "Завершена", stopped: "Остановлена", cancelled: "Отменена", active: "Задачи закрыты" };

function Details({ row }: { row: RequestDeletionRow }) {
  const date = dateFormat.format(row.createdAt);
  return <small style={{ display: "block", overflowWrap: "anywhere" }}>
    {row.projectTitle} · {STATES[row.state] ?? "Завершена"} · {date} · №{row.id.slice(-8)}
  </small>;
}

function sameSelection(a: readonly RequestDeletionRow[], b: readonly RequestDeletionRow[]): boolean {
  const current = new Map(b.map(row => [row.id, JSON.stringify(row)]));
  return a.length === b.length && a.every(row => current.get(row.id) === JSON.stringify(row));
}

function DeleteDecision({ port, query, single, close, done }: {
  port: RequestDeletionPort; query: RequestDeletionQuery; single: boolean; close: () => void; done: () => void;
}) {
  const [dialog, show] = useState<DialogState>({});
  const [selected, select] = useState<readonly string[]>(query.ids ?? []);
  const [busy, lock] = useState(false);
  useEffect(() => {
    let closed = false;
    void port.preview(query).then(
      preview => { if (!closed) show({ preview }); },
      reason => { if (!closed) show({ error: message(reason) }); },
    );
    return () => { closed = true; };
  }, [port, query]);
  const rows = dialog.preview?.rows;
  const picked = rows?.filter(row => selected.includes(row.id)) ?? [];
  const cards = picked.reduce((sum, row) => sum + row.cards, 0);
  const submit = async () => {
    lock(true);
    try {
      const ids = picked.map(row => row.id);
      const shown = single ? dialog.preview! : await port.preview({ ids });
      if (!sameSelection(picked, shown.rows)) throw Error("request_changed");
      await port.apply(ids, shown.fingerprint);
      close();
      done();
    } catch (reason) { show({ ...dialog, error: message(reason) }); }
    finally { lock(false); }
  };
  return <Decision title={single ? SINGLE : "Удалить несколько заявок"} onClose={() => { if (!busy) close(); }}>
    {dialog.error && <p role="alert">{dialog.error}</p>}
    {!rows && !dialog.error && <p role="status">{w.loading}</p>}
    {rows?.length === 0 && <p>Нет заявок, которые можно удалить.</p>}
    {single && picked[0] && <p style={{ overflowWrap: "anywhere" }}>{picked[0].title}<Details row={picked[0]} /></p>}
    {!single && !!rows?.length && <fieldset style={{ maxHeight: "min(43vh, 18rem)", overflowY: "auto", minWidth: 0 }}>
      <legend>Заявки</legend>
      {rows.map(row => <label key={row.id} style={{ display: "flex", gap: 8, alignItems: "flex-start", marginBlock: 6, overflowWrap: "anywhere" }}>
        <input type="checkbox" checked={selected.includes(row.id)} style={{ width: 16, height: 16, minHeight: 0, padding: 0, flex: "none", margin: "3px 0 0" }}
          disabled={busy || (selected.length >= 100 && !selected.includes(row.id))}
          onChange={event => {
            const checked = event.target.checked;
            select(previous => checked ? [...previous, row.id] : previous.filter(id => id !== row.id));
          }} /><span>{row.title}<Details row={row} /></span>
      </label>)}
    </fieldset>}
    {!!rows?.length && <>
      <p>Карточек: {cards}</p>
      <p>Ветки Git остаются. Треды заявки архивируются.</p>
      <p>Записи журнала остаются в базе для проверки её целостности, но не показываются.</p>
    </>}
    <div data-part="actions">
      <button disabled={busy} onClick={close}>{w.cancel}</button>
      <button disabled={busy || picked.length === 0} onClick={() => void submit()}>{single ? "Удалить" : "Удалить выбранные"}</button>
    </div>
  </Decision>;
}

function DeleteControl({ port, busy, done, query, single }: Props & { query: RequestDeletionQuery; single: boolean }) {
  const [opened, show] = useState<RequestDeletionQuery>();
  return <>
    <button disabled={busy} onClick={() => show(query)}>{single ? SINGLE : MULTIPLE}</button>
    {opened && <DeleteDecision port={port} query={opened} single={single} done={done} close={() => show(undefined)} />}
  </>;
}

export function DeleteRequestMenu({ id, ...props }: Props & { id: string }) {
  return <details>
    <summary>{w.manage}</summary>
    <DeleteControl {...props} query={{ ids: [id] }} single />
  </details>;
}

export function DeleteSeveralRequests({ query, ...props }: Props & { query: RequestDeletionQuery }) {
  return <DeleteControl {...props} query={query} single={false} />;
}
