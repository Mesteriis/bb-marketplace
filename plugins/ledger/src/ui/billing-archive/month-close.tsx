import { useState, type ReactNode } from "react";
import type { z } from "zod";
import { currencyPlaces } from "../../core/money.ts";
import { calculationTotal } from "../../core/billing/calculation.ts";
import type { billingSchemas } from "../../core/billing/contracts.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { formatDay } from "../kit/dates.ts";
import { money } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { Steps, type StepItem } from "../kit/steps.tsx";
import { closeSteps, type CloseFacts, type CloseStepAction } from "./close-steps.ts";
import { calculationTable } from "./close-table.ts";
import { accessStatus, details, useScreenAction, type Access, type Resource } from "./controls.ts";
import "./month-close.css";

type Selection = z.infer<(typeof billingSchemas)["billing.preview"]["input"]>;
type Preview = z.infer<(typeof billingSchemas)["billing.preview"]["output"]>;
type CloseInput = z.infer<(typeof billingSchemas)["billing.close"]["input"]>;
type Saved = z.infer<(typeof billingSchemas)["billing.close"]["output"]>;
type PreviewData = { kind: "preview"; selection: Selection; preview: Preview; latest: Saved | null };

export interface MonthCloseProps {
  access: Access;
  data: Resource<
    /** `lastWorkingDay` is null while the month's production calendar is unconfirmed. */
    | { kind: "unverified-rate"; lastWorkingDay: string | null }
    | PreviewData
  >;
  projectName: (id: string) => string;
  closeAllowed?: boolean;
  onClose: (input: CloseInput) => Promise<Saved>;
  /** The month's checks; without them the time and meeting steps say the check is unavailable. */
  checks?: CloseFacts["checks"];
  /** The manual rate form, shown while «Курс подтверждён» is the current step. */
  rateForm?: ReactNode;
  /** Compensations to include, shown with the calculation while it is open. */
  adjustments?: ReactNode;
  /** A step's action: open a task's section or the invoices. */
  onAction?: (action: CloseStepAction) => void;
}

/** «Закрытие месяца» as one guided path: time, meetings, rate, calculation, closed. */
export function MonthClose({ access, data, ...props }: MonthCloseProps) {
  if (access !== "allowed") return accessStatus(access);
  if (data.status === "ready" && data.value.kind === "preview") {
    const { selection, preview } = data.value;
    return <ClosePath key={JSON.stringify([selection, preview.savedVersion, preview.digest])} preview={data.value} {...props} />;
  }
  const rate: CloseFacts["rate"] = data.status === "loading" ? { status: "loading" }
    : data.status === "error" ? { status: "error", message: data.message }
    : data.value.kind === "unverified-rate" ? { status: "manual", lastWorkingDay: data.value.lastWorkingDay } : { status: "loading" };
  return <ClosePath rate={rate} {...props} />;
}

function rateDetail(calc: Preview["calculation"]): CloseFacts["rate"] {
  if (calc.kind === "calculated_direct") return { status: "notNeeded" };
  const eur = calc.fx.rates.EUR;
  const manual = calc.fx.status === "confirmed" ? " · подтверждён вручную" : "";
  return { status: "confirmed", detail: `${calc.fx.source} на ${formatDay(calc.fx.date)}: ${eur.value} RUB за ${eur.nominal} EUR${manual}` };
}

function ClosePath({ preview: loaded, rate: pending, projectName, closeAllowed = true, onClose, checks, rateForm, adjustments, onAction }:
  Omit<MonthCloseProps, "access" | "data"> & { preview?: PreviewData; rate?: CloseFacts["rate"] }) {
  const action = useScreenAction();
  const [confirmed, setConfirmed] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [rateOpen, setRateOpen] = useState(false);
  if (action.denied) return accessStatus("denied");
  const calc = loaded?.preview.calculation;
  const savedVersion = loaded?.preview.savedVersion ?? 0;
  const late = !saved && savedVersion > 0 && !!loaded?.preview.changed;
  const facts: CloseFacts = {
    checks: checks ?? { status: "ready", value: [] },
    rate: calc ? rateDetail(calc) : pending ?? { status: "loading" },
    calculation: calc ? "ready" : pending?.status === "loading" ? "loading" : pending?.status === "error" ? "error" : "waiting",
    closed: saved?.version ?? (savedVersion > 0 ? savedVersion : null),
    late,
  };
  const steps = closeSteps(facts);
  const state = (id: string) => steps.find(step => step.id === id)?.state;
  const open = state("calculation") === "active" || state("calculation") === "blocked";

  function content(id: string): ReactNode {
    if (id === "rate" && (state("rate") === "active" || rateOpen && facts.rate.status === "manual")) return rateForm;
    if (id === "rate" && calc && calc.kind === "calculated") return details([
      ["Договорная надбавка", `${calc.contract.eurSurcharge} RUB/EUR · ${calc.contract.surchargeSource}`],
      ["Согласованный курс (RUB/EUR)", `${calc.effectiveEurRate.numerator} / ${calc.effectiveEurRate.denominator}`],
      ["Календарь", calc.fx.calendarSource],
      ...(calc.fx.status === "confirmed" ? [["Ручное подтверждение", `${calc.fx.reason} · ${calc.fx.confirmedBy} · ${calc.fx.confirmedAt}`] as const] : []),
    ]);
    if (id !== "calculation" || !calc || !loaded) return undefined;
    const table = calculationTable(calc, projectName);
    const { minor: total, currency } = calculationTotal(calc);
    const previous = loaded.latest && calculationTotal(loaded.latest.calculation);
    const places = currencyPlaces(currency);
    return <>
      <DataTable label={`Расчёт за ${calc.month}`} columns={table.columns} groups={[
        { id: "work", rows: table.rows.map(row => ({ id: row.id, cells: row })) },
        { id: "totals", label: "Итого", rows: table.totals.map(row => ({ id: row.id,
          cells: row.id === "total" ? { ...row, project: <strong>{row.project}</strong>,
            [table.currency]: <strong>{row[table.currency]}</strong> } : row })) },
      ]} />
      {!calc.lines.length && <p>За период нет часов к оплате.</p>}
      {open && late && <Notice tone="warning" label="Поздние поправки">
        Закрытая версия {savedVersion} сохранится.
        {previous && ` Сумма закрытой версии: ${money(previous.minor, previous.currency, currencyPlaces(previous.currency))}.`}
        {previous && previous.currency === currency && ` Изменение: ${money((BigInt(total) - BigInt(previous.minor)).toString(), currency, places)}.`}
      </Notice>}
      {open && adjustments}
      {open && <div className="ledger-close-confirm">
        {!closeAllowed && <p>Завершите открытые проверки месяца.</p>}
        <label><input type="checkbox" checked={confirmed} disabled={action.busy}
          onChange={event => setConfirmed(event.currentTarget.checked)} />Подтверждаю сумму расчёта</label>
        <Button rank="primary" disabled={!confirmed || !closeAllowed || action.busy} onClick={() => {
          if (!confirmed || !closeAllowed) return;
          void action.run(async () => {
            setSaved(await onClose({ ...loaded.selection, expectedVersion: savedVersion, expectedDigest: loaded.preview.digest }));
          });
        }}>{late ? "Подтвердить поправки" : "Подтвердить сумму"}</Button>
      </div>}
    </>;
  }

  const items: StepItem[] = steps.map(step => ({
    id: step.id, label: step.label, state: step.state, detail: step.detail, content: content(step.id),
    action: step.action?.kind === "rate"
      ? <Button rank="secondary" aria-expanded={rateOpen} onClick={() => setRateOpen(open => !open)}>{step.action.label}</Button>
      : step.action && onAction && <Button rank={step.state === "active" ? "primary" : step.state === "done" ? "quiet" : "secondary"}
      onClick={() => onAction(step.action!)}>{step.action.label}</Button>,
  }));
  return <div className="ledger-month-close">
    <Steps label={calc ? `Закрытие месяца ${calc.month}` : "Закрытие месяца"} steps={items} />
    {action.feedback}
  </div>;
}
