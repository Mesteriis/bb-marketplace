// The money of «Клиенты»: reads that exist — the invoices, what is left to pay on the latest ones and the month's moves
// of the settlements register. Nothing is written. The month is Ledger's own, by the registry's time zone.
import { civilDay } from "../../../core/time/calendar.ts";
import { settlementSchemas } from "../../../core/settlements/contract.ts";
import { receivedOf } from "../../../ui/overview/invoices-model.ts";
import { clientInvoices, invoicedByClient } from "../../../ui/work/client-money-model.ts";
import type { ClientMoneyPort } from "../../../ui/work/client-money.tsx";
import { sessionRegistry } from "./context-bar.tsx";
import type { LedgerScreenProps } from "./index.ts";
import { registrySchema } from "./registry-catalog.ts";

type Call = (method: string, input: object, signal: AbortSignal) => Promise<unknown>;

export function clientMoneyPort(session: LedgerScreenProps["session"], call: LedgerScreenProps["call"], guarded: Call): ClientMoneyPort {
  const today = async () => civilDay(new Date(), registrySchema.parse(await sessionRegistry(session, call)).timeZone);
  return {
    async list(signal) {
      const day = await today();
      return { month: day.slice(0, 7), invoices: settlementSchemas["invoices.list"].output.parse(await guarded("invoices.list", {}, signal)) };
    },
    async card(clientId, signal) {
      const day = await today();
      const month = day.slice(0, 7);
      const invoices = settlementSchemas["invoices.list"].output.parse(await guarded("invoices.list", { clientId }, signal));
      // A draft has no place in the register: nothing is left to pay on it and nothing is asked.
      const items = await Promise.all(clientInvoices(invoices, clientId).map(async invoice => ({ invoice, restMinor: invoice.state === "draft" ? null
        : settlementSchemas["invoices.get"].output.parse(await guarded("invoices.get", { id: invoice.id }, signal)).restMinor })));
      const { moves } = settlementSchemas["settlements.moves"].output.parse(await guarded("settlements.moves", { clientId, from: `${month}-01`, through: day }, signal));
      return { month, invoiced: invoicedByClient(invoices, month).get(clientId) ?? [], received: receivedOf(moves), items };
    },
  };
}
