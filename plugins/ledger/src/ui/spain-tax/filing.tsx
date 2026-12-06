import { useState } from "react";
import type { FilingPreview } from "../../core/spain-tax/contract.ts";
import { Button } from "../kit/button.tsx";
import { DateField } from "../kit/date-field.tsx";
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";

export type FilingInput = { model: "303" | "349"; year: number; quarter: number; filedOn: string | null };

/**
 * «Записать подачу» (review 3 of the K1 audit): the model, the day on the form (or «дата неизвестна»), the preview of the
 * quarter's documents — before the day «вошло», after it «не вошло», on it (or every one after the quarter without a
 * day) chosen one by one, no default — then the record, written once.
 */
export function FilingBlock({ year, quarter, unconfirmed = [], previewFiling, recordFiling }: { year: number; quarter: number;
  /** Models of the quarter whose declaration is in the AEAT archive and counted by a provisional list (review 4). */
  unconfirmed?: readonly ("303" | "349")[];
  previewFiling(input: FilingInput): Promise<FilingPreview>;
  recordFiling(input: FilingInput & { choices: Record<string, "in" | "out">; confirmation: string }): Promise<void> }) {
  const [model, setModel] = useState<"303" | "349">(unconfirmed[0] ?? "303");
  const [day, setDay] = useState<string>();
  const [unknown, setUnknown] = useState(false);
  const [preview, setPreview] = useState<FilingPreview>();
  const [choices, setChoices] = useState<Record<string, "in" | "out">>({});
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string }>();
  const [busy, setBusy] = useState(false);
  const input = { model, year, quarter, filedOn: unknown ? null : day ?? null };
  const reset = () => { setPreview(undefined); setChoices({}); setMessage(undefined); };
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };
  const list = (label: string, rows: FilingPreview["included"]) => <section aria-label={label}>
    <h3>{label}: {rows.length}</h3>
    {rows.length > 0 && <ul className="ledger-spain-tax-list">{rows.map(row => <li key={row.key}>{formatDay(row.date)} · {row.title}: база {amount(row.baseMinor, "EUR")},
      IVA {amount(row.vatMinor, "EUR")}</li>)}</ul>}</section>;
  const chosen = preview ? preview.choose.every(row => choices[row.key]) : false;
  return <section className="ledger-spain-tax-block" aria-label="Подача декларации">
    <h2>Подача декларации</h2>
    <p className="ledger-spain-tax-muted">Состав поданной декларации записывается один раз: по дате на форме и вашему выбору по документам этого дня.
      Записи архива AEAT состав не меняют.</p>
    {unconfirmed.length > 0 && <Notice tone="warning" label="В архиве есть декларация, подача не записана">
      <p>В архиве AEAT есть декларация {unconfirmed.join(" и ")} этого квартала, подача не записана — подтвердите состав. До записи Ledger держит
        состав на момент документа архива: цифры квартала не меняются, а всё, что появилось позже, не учтено ни в одном периоде.</p>
    </Notice>}
    <div className="ledger-spain-tax-filing">
      <label>Модель
        <select value={model} onChange={event => { setModel(event.target.value as "303" | "349"); reset(); }}>
          <option value="303">303</option><option value="349">349</option>
        </select>
      </label>
      <DateField label="Дата подачи (на форме)" value={day} onChange={value => { setDay(value); reset(); }} />
      <label className="ledger-check"><input type="checkbox" checked={unknown} onChange={event => { setUnknown(event.target.checked); reset(); }} />
        Дата неизвестна</label>
      <Button disabled={busy || (!unknown && !day)} onClick={() => void run(async () => { setMessage(undefined); setChoices({}); setPreview(await previewFiling(input)); })}>
        Показать состав</Button>
    </div>
    {preview && <>
      {preview.provisional && <p className="ledger-spain-tax-muted">Запись заменит предварительный состав по документу архива
        {preview.provisional.documentOn ? ` от ${formatDay(preview.provisional.documentOn)}` : ""}; документы, появившиеся после него, — на ваше решение.</p>}
      {list("Вошло", preview.included)}
      {list("Не вошло", preview.excluded)}
      {preview.choose.length > 0 && <fieldset aria-label="Решите по каждому">
        <legend>{preview.filedOn ? `В день подачи ${formatDay(preview.filedOn)}` : "После квартала, дата подачи неизвестна"}: решите по каждому</legend>
        {preview.choose.map(row => <div key={row.key} className="ledger-spain-tax-choice">
          <span>{formatDay(row.date)} · {row.title}: база {amount(row.baseMinor, "EUR")}</span>
          {(["in", "out"] as const).map(side => <label key={side}><input type="radio" name={row.key} checked={choices[row.key] === side}
            onChange={() => setChoices(current => ({ ...current, [row.key]: side }))} /> {side === "in" ? "вошло" : "не вошло"}</label>)}
        </div>)}
      </fieldset>}
      <Button rank="primary" disabled={busy || !chosen} onClick={() => void run(async () => {
        await recordFiling({ ...input, choices, confirmation: preview.token });
        setPreview(undefined);
        setMessage({ tone: "success", text: `Подача ${model} записана.` });
      })}>Записать подачу {model}</Button>
    </>}
    {message && <Notice tone={message.tone === "error" ? "error" : "info"}>{message.text}</Notice>}
  </section>;
}
