import { useEffect, useState } from "react";
import type { ComponentProps } from "react";
import { z } from "zod";
import { currencyPlaces } from "../../../core/money.ts";
import { billingChoice, selection } from "../../../core/billing/contracts.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import { ClosePanel } from "./close.tsx";
import { Button } from "../../../ui/kit/button.tsx";
import { formatDay } from "../../../ui/kit/dates.ts";
import { Field, FieldGrid } from "../../../ui/kit/field.tsx";
import { amount } from "../../../ui/kit/money.ts";
import { Notice } from "../../../ui/kit/notice.tsx";
import { minorUnits } from "../../../ui/expense-reconciliation/controls.ts";

type CloseProps = ComponentProps<typeof ClosePanel>;
type Allocation = z.infer<typeof selection>["compensations"][number];
type Choice = z.infer<typeof billingChoice>;

const keyOf = (row: Pick<Choice, "projectId" | "expenseId">) => JSON.stringify([row.projectId, row.expenseId]);

/**
 * The close offers the client's expenses «к компенсации» dated up to the month's end; the owner ticks those this
 * invoice reimburses. Expenses left out keep waiting and do not hold the close.
 */
export function CloseWithCompensations({ projects: _projects, ...props }: Omit<CloseProps, "compensations" | "adjustments"> & { projects: readonly string[] }) {
  const [claims, setClaims] = useState<Allocation[]>([]);
  const [error, setError] = useState("");
  const session = props.client.getSession();
  const allowExpenses = !!session?.scopes.includes("expenses");
  const { data } = useFinanceData(async () => {
    if (!session || !allowExpenses) return [];
    return billingChoice.array().parse(await props.client.call("expenses.billingChoices", {
      contractId: props.contract.id, month: props.month,
    }));
  });
  const offered = data.status === "ready" ? data.value : [];
  // A new version starts from the latest one: what it holds stays chosen with the amount and basis chosen then.
  useEffect(() => {
    if (data.status !== "ready") return;
    setClaims(data.value.flatMap(row => row.included && row.eurMinor && row.basis ? [{
      projectId: row.projectId, expenseId: row.expenseId, eurMinor: row.eurMinor, basis: row.basis, originalIds: row.originalIds,
    }] : []));
  }, [data]);
  const included = new Set(claims.map(keyOf));
  const adjustments = allowExpenses && <details className="ledger-close-adjustments" open={offered.length > 0 || undefined}>
    <summary>Компенсации месяца{claims.length ? ` · выбрано ${claims.length}` : ""}</summary>
    {data.status === "loading" && <p role="status">Загрузка трат к компенсации…</p>}
    {data.status === "error" && <p role="alert">{data.message}</p>}
    {data.status === "ready" && !offered.length && <p>Трат к компенсации клиенту до конца месяца нет.</p>}
    {!!offered.length && <form aria-label="Траты к компенсации" onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const basis = String(fields.get("basis") ?? "").trim();
      const next: Allocation[] = [];
      for (const [index, row] of offered.entries()) {
        if (fields.get(`take-${index}`) !== "on") continue;
        let eurMinor = row.minor;
        if (row.currency !== "EUR") {
          try {
            eurMinor = minorUnits(String(fields.get(`euro-${index}`) ?? ""), 2, 18);
          } catch {
            setError(`Укажите сумму в евро для траты «${row.supplier}» в ${row.currency}.`);
            return;
          }
        }
        const parsed = selection.shape.compensations.element.safeParse({
          projectId: row.projectId, expenseId: row.expenseId, originalIds: row.originalIds, eurMinor,
          // An expense the latest version holds keeps the basis it was invoiced with.
          basis: row.included && row.basis ? row.basis : basis,
        });
        if (!parsed.success) {
          setError("Укажите основание компенсации и положительную сумму в евро.");
          return;
        }
        next.push(parsed.data);
      }
      setError("");
      setClaims(next);
    }}>
      <ul className="ledger-close-compensations">
        {offered.map((row, index) => <li key={keyOf(row)} className="ledger-check">
          <input type="checkbox" id={`take-${index}`} name={`take-${index}`} defaultChecked={included.has(keyOf(row))} key={String(included.has(keyOf(row)))} />
          <label htmlFor={`take-${index}`}>
            {row.supplier} · {formatDay(row.date)} · {amount(row.minor, row.currency, currencyPlaces(row.currency))}
          </label>
          {row.currency !== "EUR" && <Field label="В евро">{control =>
            <input {...control} name={`euro-${index}`} inputMode="decimal" maxLength={24}
              defaultValue={row.eurMinor ? `${row.eurMinor.slice(0, -2) || "0"}.${row.eurMinor.slice(-2).padStart(2, "0")}` : undefined} />}</Field>}
        </li>)}
      </ul>
      <FieldGrid>
        <Field label="Основание компенсации" wide>{control =>
          <input {...control} name="basis" required maxLength={2000} defaultValue="Возмещение расходов по договору" />}</Field>
      </FieldGrid>
      <div><Button rank="secondary" type="submit">Включить выбранные в расчёт</Button></div>
    </form>}
    {error && <Notice tone="error">{error}</Notice>}
  </details>;
  return <ClosePanel key={JSON.stringify(claims)} {...props} compensations={claims} adjustments={adjustments || undefined} />;
}
