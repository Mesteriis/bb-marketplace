import { useState } from "react";
import type { ComponentProps } from "react";
import { z } from "zod";
import { selection } from "../../../core/billing/contracts.ts";
import { createExpenseReads } from "../operation-screens/expenses.ts";
import { createOperationCall } from "../operation-screens/session.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import { ClosePanel } from "./close.tsx";

type CloseProps = ComponentProps<typeof ClosePanel>;
type Allocation = z.infer<typeof selection>["compensations"][number];

export function CloseWithCompensations({ projects, ...props }: Omit<CloseProps, "compensations"> & { projects: readonly string[] }) {
  const [claims, setClaims] = useState<Allocation[]>([]);
  const [error, setError] = useState("");
  const session = props.client.getSession();
  const allowExpenses = session?.scopes.includes("expenses") && !!projects.length;
  const { data } = useFinanceData(async () => {
    if (!session || !allowExpenses) return [];
    const call = createOperationCall({
      getSession: props.client.getSession,
      call: (method, input = {}) => props.client.call(method, input),
    }, session);
    const result = await Promise.all(projects.map(async projectId => {
      const reads = createExpenseReads(call, projectId);
      const expenses = await reads.expenses();
      const eligible = expenses.filter(row => row.date.startsWith(props.month));
      const claims = await reads.compensations(eligible);
      return claims.filter(row => row.status === "confirmed").map(claim => ({
        ...claim, expense: eligible.find(row => row.id === claim.expenseId)!,
      }));
    }));
    return result.flat();
  });
  const eligible = data.status === "ready" ? data.value : [];
  return <>
    {allowExpenses && <details>
      <summary>Компенсации месяца</summary>
      {data.status === "loading" && <p role="status">Загрузка подтверждённых компенсаций…</p>}
      {data.status === "error" && <p role="alert">{data.message}</p>}
      {data.status === "ready" && !eligible.length && <p>Подтверждённых компенсаций за месяц нет.</p>}
      {!!eligible.length && <form onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const row = eligible[Number(fields.get("receipt"))];
        if (!row) return;
        const parsed = selection.shape.compensations.element.safeParse({
          projectId: row.projectId, expenseId: row.expenseId, originalIds: [row.receiptId],
          eurMinor: row.currency === "EUR" ? row.minor : fields.get("euro"), basis: fields.get("basis"),
        });
        if (!parsed.success) {
          setError("Укажите основание и сумму в евроцентах для чека в другой валюте.");
          return;
        }
        setError("");
        setClaims(previous => [...previous.filter(item => item.expenseId !== row.expenseId || item.projectId !== row.projectId), parsed.data]);
      }}>
        <label>Подтверждённый чек <select name="receipt">
          {eligible.map((row, i) => <option key={row.receiptId} value={i}>
            {row.expense.supplier} · {row.receiptName} · {row.currency}
          </option>)}
        </select></label>
        <label>Сумма в евроцентах для чека в другой валюте <input name="euro" inputMode="numeric" /></label>
        <label>Основание компенсации <input name="basis" required maxLength={2000} /></label>
        <button type="submit">Включить в расчёт</button>
      </form>}
      {claims.length > 0 && <ul>{claims.map(claim => <li key={JSON.stringify([claim.projectId, claim.expenseId])}>
        {eligible.find(row => row.receiptId === claim.originalIds[0])?.receiptName ?? claim.expenseId} · {claim.eurMinor} евроцентов
        <button type="button" onClick={() => setClaims(previous => previous.filter(item => item !== claim))}>Убрать из расчёта</button>
      </li>)}</ul>}
      {error && <p role="alert">{error}</p>}
    </details>}
    <ClosePanel key={JSON.stringify(claims)} {...props} compensations={claims} />
  </>;
}
