import { useState } from "react";
import type { FormEvent, ComponentProps } from "react";
import { z } from "zod";
import { billingSchemas } from "../../../core/billing/contracts.ts";
import { MonthClosePanel } from "../finance-screens/index.ts";
import type { ManualRequirement } from "../finance-screens/billing.ts";
import { JiraNotices } from "../../../ui/work/jira-notices.tsx";
import { DateField } from "../../../ui/kit/date-field.tsx";
import { Field, FieldGrid } from "../../../ui/kit/field.tsx";
import { Button } from "../../../ui/kit/button.tsx";
import { Notice } from "../../../ui/kit/notice.tsx";
import { jiraProjectSchemas } from "../jira/contract.ts";
import { useFinanceData } from "../finance-screens/resource.ts";

/** Jira problems of the contract's client; silent without the time scope. */
function JiraCloseNotices({ client, clientId }: Pick<Props, "client"> & { clientId: string }) {
  const { data } = useFinanceData(async () => jiraProjectSchemas["jira.notices"].output
    .parse(await client.call("jira.notices", { clientId })).notices);
  if (data.status !== "ready") return null;
  return <JiraNotices notices={data.value} place="close" />;
}

type Props = Omit<ComponentProps<typeof MonthClosePanel>, "confirmationId" | "manualRates" | "onRateRequirement" | "rateForm">;

export function ClosePanel(props: Props) {
  const { client, contract, month } = props;
  const [confirmationId, confirm] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The month close panel learns the requirement from its own preview, so no extra preview runs here.
  const [requirement, setRequirement] = useState<ManualRequirement | null>(null);
  const manual = requirement?.required ? requirement : null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!manual || busy) return;
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const field = (name: string) => String(values.get(name) ?? "");
      const payload = billingSchemas["billing.confirmRates"].input.parse({
        contractId: contract.id, month,
        snapshot: {
          date: manual.date ?? field("date"), source: field("source"), calendarSource: field("calendar"),
          reason: field("reason"), baseCurrency: "RUB",
          rates: {
            RUB: { nominal: 1, value: "1" },
            EUR: { nominal: Number(field("eurNominal")), value: field("eur") },
            USD: { nominal: Number(field("usdNominal")), value: field("usd") },
          },
        },
      });
      const result = billingSchemas["billing.confirmRates"].output.parse(await client.call("billing.confirmRates", payload));
      confirm(result.id);
    } catch (error) {
      setError(error instanceof z.ZodError ? "Проверьте значения и источники курса."
        : error instanceof Error ? error.message : "Не удалось подтвердить курс.");
    } finally {
      setBusy(false);
    }
  }

  // Shown by the close path only while «Курс подтверждён» is the current step.
  const rateForm = manual && !confirmationId && <form className="ledger-manual-rate" onSubmit={event => void submit(event)}>
    <h3>Подтверждение ручного курса</h3>
    <FieldGrid>
      <Field label="Последний рабочий день">{control => manual.date
        ? <DateField {...control} value={manual.date} />
        : <DateField {...control} name="date" required min={month + "-01"} max={month + "-31"} />}</Field>
      <Field label="Источник календаря" wide>{control => <input {...control} name="calendar" required maxLength={2000} />}</Field>
      <Field label="Источник котировок" wide>{control => <input {...control} name="source" required maxLength={2000} />}</Field>
      <Field label="Причина ручного подтверждения" wide>{control => <input {...control} name="reason" required maxLength={2000} />}</Field>
      <Field label="Курс EUR в RUB">{control => <input {...control} name="eur" inputMode="decimal" required />}</Field>
      <Field label="Номинал EUR">{control => <input {...control} name="eurNominal" type="number" min="1" defaultValue="1" required />}</Field>
      <Field label="Курс USD в RUB">{control => <input {...control} name="usd" inputMode="decimal" required />}</Field>
      <Field label="Номинал USD">{control => <input {...control} name="usdNominal" type="number" min="1" defaultValue="1" required />}</Field>
    </FieldGrid>
    {error && <Notice tone="error">{error}</Notice>}
    <div><Button rank="primary" type="submit" disabled={busy}>Подтвердить ручной курс</Button></div>
  </form>;

  return <div className="ledger-close-panel">
    <JiraCloseNotices client={client} clientId={contract.clientId} />
    {confirmationId && <Notice>Курс подтверждён.</Notice>}
    <MonthClosePanel {...props} confirmationId={confirmationId} onRateRequirement={setRequirement} rateForm={rateForm || undefined} />
  </div>;
}
