// The list of «Клиенты»: what each client was invoiced in Ledger's month, read once for all the clients.
import { useEffect, useState } from "react";
import { inMonth } from "../overview/invoices-model.ts";
import { invoicedByClient, invoicedText } from "./client-money-model.ts";
import type { ClientMoneyPort } from "./client-money.tsx";

type Invoiced = { caption: string; text(clientId: string): string };
/** The rows keep one shape while the sums are on their way: the list does not jump when they come. */
const loading: Invoiced = { caption: "Суммы за месяц загружаются…", text: () => "…" };

/** The caption and each client's sum; nothing without the port, and nothing when the read fails — the list stays as it was. */
export function useInvoicedByClient(port: ClientMoneyPort | undefined) {
  const list = port?.list;
  const [value, setValue] = useState<Invoiced | undefined>(() => list ? loading : undefined);
  useEffect(() => {
    if (!list) return setValue(undefined);
    setValue(current => current ?? loading);
    const controller = new AbortController();
    list(controller.signal).then(({ month, invoices }) => {
      if (controller.signal.aborted) return;
      const sums = invoicedByClient(invoices, month);
      setValue({ caption: `Сумма в строке — выставлено в ${inMonth[Number(month.slice(5, 7)) - 1] ?? month}.`, text: clientId => invoicedText(sums.get(clientId)) });
    }, () => { if (!controller.signal.aborted) setValue(undefined); });
    return () => controller.abort();
  }, [list]);
  return value;
}
