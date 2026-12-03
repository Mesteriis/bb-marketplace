import { useState } from "react";
import type { ComponentProps } from "react";
import { z } from "zod";
import { billingChoice, selection } from "../../../core/billing/contracts.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import { ClosePanel } from "./close.tsx";

type CloseProps = ComponentProps<typeof ClosePanel>;
type Allocation = z.infer<typeof selection>["compensations"][number];

export function CloseWithCompensations({ projects, ...props }: Omit<CloseProps, "compensations" | "adjustments"> & { projects: readonly string[] }) {
  const [claims, setClaims] = useState<Allocation[]>([]);
  const [error, setError] = useState("");
  const session = props.client.getSession();
  const allowExpenses = session?.scopes.includes("expenses") && !!projects.length;
  const { data } = useFinanceData(async () => {
    if (!session || !allowExpenses) return [];
    return billingChoice.array().parse(await props.client.call("expenses.billingChoices", {
      contractId: props.contract.id, month: props.month,
    }));
  });
  const eligible = data.status === "ready" ? data.value : [];
  const adjustments = allowExpenses && <details className="ledger-close-adjustments">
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
            {row.supplier} · {row.receiptName} · {row.currency}{row.ambiguous ? " · выберите договор" : ""}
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
    </details>;
  return <ClosePanel key={JSON.stringify(claims)} {...props} compensations={claims} adjustments={adjustments || undefined} />;
}
