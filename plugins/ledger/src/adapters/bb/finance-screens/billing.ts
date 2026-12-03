import { issuanceChannel } from "../../../core/billing/calculation.ts";
import { createElement as h, useRef } from "react";
import type { z } from "zod";
import {
  billingSchemas as schemas, manualRateMessage, manualRequirement, type BillingKey, type manualInput, type selection,
} from "../../../core/billing/contracts.ts";
import { MonthClose, type MonthCloseProps } from "../../../ui/billing-archive/index.ts";
import { button, useScreenAction } from "../../../ui/billing-archive/controls.ts";
import { LedgerClientError } from "../client/errors.ts";
import { FinanceBoundary, downloadFinanceFile, useFinanceData } from "./resource.ts";
import { billingRefusal } from "./refusal.ts";
import { requireSelection, type FinanceClient, type FinanceRpc } from "./rpc.ts";

export type ManualRequirement = z.infer<typeof manualRequirement>;

type BillingSelection = z.infer<typeof selection>;
type Party = { clientId: string; contract: { id: string; clientId: string } };
type ClosePanelProps = Party & {
  client: FinanceClient;
  month: string;
  compensations: BillingSelection["compensations"];
  confirmationId?: string;
  manualRates?: z.infer<typeof manualInput>;
  projectName: (id: string) => string;
  closeAllowed?: boolean;
  /** Reports after every preview whether the month's rate awaits manual confirmation (null when it does not). */
  onRateRequirement?: (requirement: ManualRequirement | null) => void;
} & Pick<MonthCloseProps, "checks" | "rateForm" | "adjustments" | "onAction">;

function matches(key: BillingKey, value: BillingKey) {
  return key.contractId === value.contractId && key.month === value.month;
}

export function MonthClosePanel({ client, ...props }: ClosePanelProps) {
  return h(FinanceBoundary, {
    client, scope: "time",
    selection: JSON.stringify([props.clientId, props.contract, props.month, props.compensations, props.confirmationId, props.manualRates]),
    render: rpc => h(CloseData, { ...props, rpc }),
  });
}

function CloseData({ rpc, clientId, contract, month, compensations, confirmationId, manualRates, projectName, closeAllowed, onRateRequirement, ...path }: Omit<ClosePanelProps, "client"> & { rpc: FinanceRpc }) {
  const confirmation = useRef(confirmationId);
  const action = useScreenAction();
  const key = { contractId: contract.id, month };
  const { data, refresh } = useFinanceData<Extract<MonthCloseProps["data"], { status: "ready" }>["value"]>(async () => {
    requireSelection(contract.clientId === clientId);
    const selection = schemas["billing.preview"].input.parse({ ...key, compensations, confirmationId: confirmation.current });
    let preview;
    try {
      preview = await rpc("billing.preview", selection, schemas["billing.preview"].output);
    } catch (error) {
      if (error instanceof LedgerClientError && error.reason === manualRateMessage && !confirmation.current) {
        // Only the date is missing from the refusal. If this lookup fails, the original refusal is shown.
        const manual = await rpc("billing.manualRequirement", { ...key, compensations }, manualRequirement)
          .catch(() => null);
        if (manual?.required) {
          onRateRequirement?.(manual);
          return { kind: "unverified-rate", lastWorkingDay: manual.date };
        }
      }
      onRateRequirement?.(null);
      throw billingRefusal(error);
    }
    onRateRequirement?.(null);
    const latest = await rpc("billing.latest", key, schemas["billing.latest"].output);
    requireSelection(preview.calculation.month === month && (preview.calculation.kind === "calculated_direct"
      ? preview.calculation.contractId : preview.calculation.contract.contractId) === contract.id
      && (latest === null ? preview.savedVersion === 0 : matches(key, latest) && preview.savedVersion === latest.version));
    return { kind: "preview", selection, preview, latest };
  });
  return h("div", null, h(MonthClose, {
    access: "allowed", data, projectName, closeAllowed, ...path,
    async onClose(input) {
      requireSelection(closeAllowed !== false && data.status === "ready" && data.value.kind === "preview"
        && JSON.stringify(schemas["billing.close"].input.parse(input)) === JSON.stringify(
          schemas["billing.close"].input.parse({ ...data.value.selection, expectedVersion: data.value.preview.savedVersion, expectedDigest: data.value.preview.digest }),
        ));
      try {
        const saved = await rpc("billing.close", input, schemas["billing.close"].output).catch(error => {
          throw billingRefusal(error);
        });
        requireSelection(matches(key, saved));
        return saved;
      } finally {
        await refresh();
      }
    },
  }), manualRates && (data.status === "error" || data.status === "ready" && data.value.kind === "unverified-rate")
    && contract.clientId === clientId
    && button("Подтвердить ручной курс", () => void action.run(async () => {
      const input = schemas["billing.confirmRates"].input.parse({ ...key, snapshot: manualRates });
      const confirmed = await rpc("billing.confirmRates", input, schemas["billing.confirmRates"].output);
      confirmation.current = confirmed.id;
      await refresh();
      return "Курс подтверждён";
    }), action.busy), action.feedback);
}
