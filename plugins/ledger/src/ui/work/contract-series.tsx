// The contract's invoice series in its card (K1c): the code, the last numbers before Ledger by year, the next number —
// or, while the year is not started (a year starts only by the owner's word, 0 included), the suggestion and the numbers taken. Setting the code or the last number goes
// through a preview dialog that says what changes and what cannot be undone after the first issued invoice.
import { useEffect, useState } from "react";
import { Button } from "../kit/button.tsx";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";

export type SeriesState = {
  code: string | null; lastBefore: Readonly<Record<string, number>>; fixed: boolean;
  /** The number the next issue takes, made by the server's one function; null while the year is not started. */
  nextReference: string | null;
  start: { year: number; suggested: number; taken: readonly number[] } | null;
};
export type SeriesChange = { code: string; lastBefore: { year: number; n: number } | null };
export type SeriesPreview = { code: string; lastBefore: Readonly<Record<string, number>>; taken: readonly number[]; token: string };
export type SeriesPort = {
  read(contractId: string, signal: AbortSignal): Promise<SeriesState>;
  preview(contractId: string, change: SeriesChange): Promise<SeriesPreview>;
  apply(contractId: string, change: SeriesChange, token: string): Promise<void>;
};

const years = (lastBefore: Readonly<Record<string, number>>) => Object.entries(lastBefore).sort(([a], [b]) => a.localeCompare(b))
  .map(([year, n]) => `${year} — № ${n}`).join(", ");

export function ContractSeries({ contractId, port, canEdit }: { contractId: string; port: SeriesPort; canEdit: boolean }) {
  const [state, setState] = useState<{ status: "loading" } | { status: "ready"; value: SeriesState } | { status: "error"; message: string }>({ status: "loading" });
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState(false);
  const [code, setCode] = useState("");
  const [year, setYear] = useState("");
  const [last, setLast] = useState("");
  const [preview, setPreview] = useState<{ change: SeriesChange; value: SeriesPreview }>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string }>();
  useEffect(() => {
    const controller = new AbortController();
    port.read(contractId, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setState({ status: "ready", value });
      setCode(value.code ?? "");
      setYear(String(value.start?.year ?? new Date().getUTCFullYear()));
      setLast(value.start ? String(value.start.suggested) : "");
    }, (error: unknown) => {
      if (!controller.signal.aborted) setState({ status: "error", message: error instanceof Error ? error.message : "Серия недоступна." });
    });
    return () => controller.abort();
  }, [contractId, port, reload]);

  if (state.status === "loading") return <p role="status">Загрузка серии счетов…</p>;
  if (state.status === "error") return <Notice tone="error">{state.message}</Notice>;
  const series = state.value;
  const change = (): SeriesChange => ({ code: code.trim(), lastBefore: /^[0-9]{1,6}$/u.test(last) && /^[0-9]{4}$/u.test(year)
    ? { year: Number(year), n: Number(last) } : null });

  return <section className="ledger-contract-series" aria-label="Серия счетов договора">
    <div className="ledger-contract-head"><h3>Серия счетов</h3>
      {canEdit && <Button aria-expanded={editing} onClick={() => setEditing(open => !open)}>
        {series.code ? "Изменить серию" : "Задать код серии"}</Button>}</div>
    <dl className="ledger-series-facts">
      <div><dt>Код серии</dt><dd>{series.code ?? "Не задан"}</dd></div>
      <div><dt>Последний номер до Ledger</dt><dd>{years(series.lastBefore) || "Не задан"}</dd></div>
      <div><dt>Следующий номер</dt><dd>{series.nextReference ?? (series.code ? "серия года не начата" : "—")}</dd></div>
    </dl>
    {series.code && series.start && <Notice tone="warning" label="Серия года не начата"><p>{series.start.taken.length
      ? `За ${series.start.year} год у договора есть прежние счета (№№ ${series.start.taken.join(", ")}). Подтвердите последний номер до Ledger — предложено ${series.start.suggested}; до этого счёт по серии в этом году не выпускается.`
      : `Серия ${series.start.year} года не начата: подтвердите последний номер до Ledger — 0, если счетов этого года до Ledger не было. До этого счёт по серии не выпускается; перенесённые позже счета с номерами выше старта будут «вне серии».`}</p></Notice>}
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
    {canEdit && editing && <form className="ledger-settlement-form" aria-label="Изменение серии" onSubmit={event => {
      event.preventDefault();
      setBusy(true);
      setMessage(undefined);
      const next = change();
      port.preview(contractId, next).then(value => setPreview({ change: next, value }),
        (error: unknown) => setMessage({ tone: "error", text: error instanceof Error ? error.message : "Предпросмотр не получен." }))
        .finally(() => setBusy(false));
    }}>
      <fieldset disabled={busy}>
        <FieldGrid>
          <Field label="Код серии" hint="Заглавная латиница, цифры, дефис; 2–12 знаков">
            {control => <input {...control} value={code} required maxLength={12} readOnly={series.fixed}
              onChange={event => setCode(event.target.value.toUpperCase())} />}</Field>
          <Field label="Год">{control => <input {...control} value={year} inputMode="numeric" maxLength={4} onChange={event => setYear(event.target.value)} />}</Field>
          <Field label="Последний номер до Ledger" hint="Необязателен; только вперёд">
            {control => <input {...control} value={last} inputMode="numeric" maxLength={6} onChange={event => setLast(event.target.value)} />}</Field>
        </FieldGrid>
        <div className="ledger-settlement-actions"><Button rank="secondary" type="submit">Посмотреть изменения</Button></div>
      </fieldset>
    </form>}
    {preview && <ConfirmDialog title="Изменить серию счетов?" confirm="Подтвердить" busy={busy} onCancel={() => setPreview(undefined)}
      onConfirm={() => {
        setBusy(true);
        port.apply(contractId, preview.change, preview.value.token).then(() => {
          setPreview(undefined);
          setEditing(false);
          setMessage({ tone: "info", text: `Серия счетов: ${preview.value.code}.` });
          setReload(count => count + 1);
        }, (error: unknown) => setMessage({ tone: "error", text: error instanceof Error ? error.message : "Серия не изменена." }))
          .finally(() => setBusy(false));
      }}>
      <ul className="ledger-settlement-list" aria-label="Что изменится">
        <li><span>Код серии</span><span>{series.code ?? "—"} → {preview.value.code}</span></li>
        <li><span>Последний номер до Ledger</span><span>{years(series.lastBefore) || "—"} → {years(preview.value.lastBefore) || "—"}</span></li>
        {preview.value.taken.length > 0 && <li><span>Заняты прежними счетами</span><span>№№ {preview.value.taken.join(", ")}</span></li>}
      </ul>
      <p>После первого выпущенного счёта код серии не меняется; последний номер до Ledger меняется только вперёд и только до первого
        счёта года.</p>
    </ConfirmDialog>}
  </section>;
}
