import { useEffect, useRef, useState } from "react";
import { spainTaxRpcSchemas as schemas } from "../../../core/spain-tax/contract.ts";
import { civilDay } from "../../../core/time/calendar.ts";
import { Notice } from "../../../ui/kit/notice.tsx";
import { SpainTaxScreen } from "../../../ui/spain-tax/index.tsx";
import { monthQuarter, quarterMonth } from "../../../ui/spain-tax/model.ts";
import { LedgerClientError } from "../client/index.ts";
import { useFinanceData } from "../finance-screens/resource.ts";
import type { LedgerScreenProps } from "./index.ts";

/** The server's own text for a refused change, the client's general text otherwise. */
async function explained<T>(request: Promise<T>) {
  try {
    return await request;
  } catch (error) {
    if (error instanceof LedgerClientError && error.reason) throw new Error(error.reason);
    throw error;
  }
}

/** «Налоги Испании»: the spainTax.* RPC behind the screen. */
export function ConnectedSpainTax({ call, session }: LedgerScreenProps) {
  if (!session.scopes.includes("archive")) return <Notice tone="warning">Налоги Испании доступны с правом на архив.</Notice>;
  return <SpainTaxData call={call} />;
}

function SpainTaxData({ call }: Pick<LedgerScreenProps, "call">) {
  const today = civilDay(new Date(), "UTC");
  const [month, setMonth] = useState(() => {
    const { year, quarter } = monthQuarter(today.slice(0, 7));
    return quarterMonth(year, quarter);
  });
  const { year, quarter: index } = monthQuarter(month);
  const { data: quarter, refresh: refreshQuarter } = useFinanceData(async () =>
    schemas["spainTax.quarter"].output.parse(await call("spainTax.quarter", { year, quarter: index })));
  const { data: invoices, refresh: refreshInvoices } = useFinanceData(async () =>
    schemas["spainTax.invoices"].output.parse(await call("spainTax.invoices", { year })).rows);
  const { data: suppliers, refresh: refreshSuppliers } = useFinanceData(async () =>
    schemas["spainTax.suppliers"].output.parse(await call("spainTax.suppliers", { year })).rows);
  const { data: reconcile, refresh: refreshReconcile } = useFinanceData(async () =>
    schemas["spainTax.reconcile"].output.parse(await call("spainTax.reconcile", { year })));
  const refreshAll = () => Promise.all([refreshQuarter(), refreshInvoices(), refreshSuppliers(), refreshReconcile()]);
  const shown = useRef(month);
  useEffect(() => {
    if (shown.current !== month) {
      const yearChanged = shown.current.slice(0, 4) !== month.slice(0, 4);
      void (yearChanged ? refreshAll() : refreshQuarter());
    }
    shown.current = month;
  }, [month]);

  return <SpainTaxScreen month={month} setMonth={setMonth} quarter={quarter} invoices={invoices} suppliers={suppliers} reconcile={reconcile}
    classifyInvoice={async decision => {
      await explained(call("spainTax.classifyInvoice", decision));
      await refreshAll();
    }}
    classify={async decision => {
      await explained(call("spainTax.classify", decision));
      await refreshAll();
    }}
    recordFiled={async input => {
      await explained(call("spainTax.recordFiled", input));
      await refreshAll();
    }}
    previewFiling={async input => schemas["spainTax.previewFiling"].output.parse(await explained(call("spainTax.previewFiling", input)))}
    recordFiling={async input => {
      await explained(call("spainTax.recordFiling", input));
      await refreshAll();
    }}
    previewAmendment={async input => schemas["spainTax.previewAmendment"].output.parse(await explained(call("spainTax.previewAmendment", input)))}
    recordAmendment={async input => {
      await explained(call("spainTax.recordAmendment", input));
      await refreshAll();
    }}
    previewAmendmentFix={async input => schemas["spainTax.previewAmendmentFix"].output.parse(await explained(call("spainTax.previewAmendmentFix", input)))}
    fixAmendment={async input => {
      await explained(call("spainTax.fixAmendment", input));
      await refreshAll();
    }} />;
}
