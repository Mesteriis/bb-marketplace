import { useState } from "react";
import type { FiledInput, ReconcileRow } from "../../core/spain-tax/contract.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import type { SpainTaxScreenProps } from "./index.tsx";
import { outcomeOptions, outcomeWarning, parseEuro } from "./model.ts";

const roman = ["I", "II", "III", "IV"];
const money = (minor: string | null) => minor === null ? "—" : amount(minor, "EUR");

/** «Сверка с поданным»: Ledger's estimate of each quarter against the filed 303 and 130 of the AEAT archive. */
export function ReconcileBlock({ reconcile, recordFiled }: SpainTaxScreenProps) {
  const [open, setOpen] = useState<string>();
  return <section className="ledger-spain-tax-block" aria-label="Сверка с поданным">
    <h2>Сверка с поданным</h2>
    {reconcile.status === "loading" && <p role="status">Загрузка сверки…</p>}
    {reconcile.status === "error" && <Notice tone="error">{reconcile.message}</Notice>}
    {reconcile.status === "ready" && <>
      <DataTable label={`Сверка ${reconcile.value.year}`} columns={[
        { key: "quarter", label: "Квартал" }, { key: "model", label: "Модель" }, { key: "ledger", label: "Оценка Ledger", align: "end" },
        { key: "filed", label: "Подано", align: "end" }, { key: "difference", label: "Разница", align: "end" },
        { key: "source", label: "Источник и причины" },
      ]} groups={[{ id: "rows", rows: reconcile.value.rows.map(row => {
        const id = `${row.quarter}:${row.model}`;
        return {
          id,
          cells: {
            quarter: `${roman[row.quarter - 1]} квартал`, model: row.model,
            ledger: <span className="ledger-spain-tax-amount">{money(row.ledgerMinor)}</span>,
            filed: <span className="ledger-spain-tax-amount">{money(row.filedMinor)}</span>,
            difference: <span className="ledger-spain-tax-amount" data-tone={row.differenceMinor && row.differenceMinor !== "0" ? "warning" : undefined}>
              {money(row.differenceMinor)}</span>,
            source: <span className="ledger-spain-tax-lines"><span>{row.filedSource}</span>
              {row.reasons.length > 0 && <ul className="ledger-spain-tax-list ledger-spain-tax-muted">
                {row.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>}
              {row.declarationId && <span><Button rank="quiet" aria-expanded={open === id}
                aria-label={`Результат поданной ${row.model} за ${roman[row.quarter - 1]} квартал`}
                onClick={() => setOpen(current => current === id ? undefined : id)}>{open === id ? "Свернуть" : "Внести результат"}</Button></span>}
            </span>,
          },
          detail: open === id && row.declarationId ? <FiledForm row={row} declarationId={row.declarationId} save={async input => {
            await recordFiled(input);
            setOpen(undefined);
          }} /> : undefined,
        };
      }) }]} />
      {reconcile.value.notes.map(note => <p key={note} className="ledger-spain-tax-muted">{note}</p>)}
    </>}
  </section>;
}

function FiledForm({ row, declarationId, save }: { row: ReconcileRow; declarationId: string; save(input: FiledInput): Promise<void> }) {
  const action = useAction();
  const [result, setResult] = useState(row.filedMinor === null ? "" : amount(row.filedMinor, "EUR"));
  const [pending, setPending] = useState("0");
  const [outcome, setOutcome] = useState<"" | NonNullable<FiledInput["outcome"]>>("");
  const [error, setError] = useState<string>();
  const warning = outcomeWarning(outcome, parseEuro(result));
  return <form className="ledger-spain-tax-form" aria-label={`Результат поданной ${row.model}`} onSubmit={event => {
    event.preventDefault();
    const resultMinor = parseEuro(result);
    const pendingMinor = parseEuro(pending);
    if (resultMinor === null || pendingMinor === null || pendingMinor.startsWith("-")) {
      setError("Введите сумму в евро, например −14,11.");
      return;
    }
    setError(undefined);
    void action.run(() => save({ declarationId, resultMinor, pendingMinor, ...outcome ? { outcome } : {} }));
  }}>
    <FieldGrid>
      <Field label={row.model === "303" ? "Результат, casilla 71" : "Результат декларации"} hint="Минус — a compensar или к возврату"
        error={error}>{control => <input {...control} value={result} inputMode="decimal" onChange={event => setResult(event.target.value)} />}</Field>
      {row.model === "303" && <Field label="Остаток к зачёту, casilla 87">{control => <input {...control} value={pending} inputMode="decimal"
        onChange={event => setPending(event.target.value)} />}</Field>}
      {row.model === "303" && <Field label="Вид результата" hint={row.quarter === 4
        ? "Возврат не переносится в следующий квартал (ст. 99.Cinco LIVA)" : "Возврат можно запросить только в IV квартале (ст. 115.Uno LIVA)"}>{control =>
        <select {...control} value={outcome} onChange={event => setOutcome(event.target.value as typeof outcome)}>
          {outcomeOptions(row.quarter).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>}</Field>}
    </FieldGrid>
    {row.model === "303" && warning && <Notice tone="warning">{warning}</Notice>}
    <div className="ledger-spain-tax-actions">
      <Button rank="primary" type="submit" disabled={action.busy}>Сохранить результат</Button>
    </div>
    {action.feedback}
  </form>;
}
