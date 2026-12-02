import { useState } from "react";
import type { FormEvent, ComponentProps } from "react";
import { z } from "zod";
import { billingSchemas } from "../../../core/billing/contracts.ts";
import { MonthClosePanel } from "../finance-screens/index.ts";
import type { ManualRequirement } from "../finance-screens/billing.ts";
import { jiraNoticeText } from "../../../ui/work/jira-notice.ts";
import { jiraProjectSchemas } from "../jira/contract.ts";
import { useFinanceData } from "../finance-screens/resource.ts";

/** Jira problems of the contract's client; silent without the time scope. */
function JiraCloseNotices({ client, clientId }: Pick<Props, "client"> & { clientId: string }) {
  const { data } = useFinanceData(async () => jiraProjectSchemas["jira.notices"].output
    .parse(await client.call("jira.notices", { clientId })).notices);
  if (data.status !== "ready" || !data.value.length) return null;
  return <div className="lw-notice" role="alert" aria-label="Подключения Jira">
    <ul>{data.value.map(notice => <li key={notice.instance}>{jiraNoticeText(notice, "close")}</li>)}</ul>
  </div>;
}

type Props = Omit<ComponentProps<typeof MonthClosePanel>, "confirmationId" | "manualRates" | "onRateRequirement">;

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

  return <>
    <JiraCloseNotices client={client} clientId={contract.clientId} />
    <MonthClosePanel {...props} confirmationId={confirmationId} onRateRequirement={setRequirement} />
    {manual && !confirmationId && <form onSubmit={event => void submit(event)}>
      <h2>Подтверждение ручного курса</h2>
      <label>Последний рабочий день {manual.date
        ? <input type="date" readOnly value={manual.date} />
        : <input name="date" type="date" required min={month + "-01"} max={month + "-31"} />}</label>
      <label>Источник календаря <input name="calendar" required maxLength={2000} /></label>
      <label>Источник котировок <input name="source" required maxLength={2000} /></label>
      <label>Причина ручного подтверждения <input name="reason" required maxLength={2000} /></label>
      <label>Курс EUR в RUB <input name="eur" inputMode="decimal" required /></label>
      <label>Номинал EUR <input name="eurNominal" type="number" min="1" defaultValue="1" required /></label>
      <label>Курс USD в RUB <input name="usd" inputMode="decimal" required /></label>
      <label>Номинал USD <input name="usdNominal" type="number" min="1" defaultValue="1" required /></label>
      <button type="submit" disabled={busy}>Подтвердить ручной курс</button>
    </form>}
    {error && <p role="alert">{error}</p>}
    {confirmationId && <p role="status">Курс подтверждён.</p>}
  </>;
}
