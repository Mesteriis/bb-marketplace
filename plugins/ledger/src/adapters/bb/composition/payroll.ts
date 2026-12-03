import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { payrollRpcSchemas } from "../../../core/payroll/contract.ts";
import { ReconciliationError } from "../../../core/reconciliation/payment.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { stopPdfReading } from "../payroll/pdf-text.ts";
import type { Payroll } from "../payroll/service.ts";

/** The owner's payroll RPC; `bb` is already scoped to the owner's archive right. */
export function registerPayroll(bb: BbPluginApi, payroll: Payroll, resolveActor: () => Actor) {
  async function run<T>(action: (actor: Actor) => Promise<T>) {
    const actor = resolveActor();
    try {
      return await action(actor);
    } catch (error) {
      if (!(error instanceof ReconciliationError)) throw error;
      throw new experimental_PluginRpcRefusal({ code: "invalid", message: error.message });
    }
  }
  const selection = ({ clientId, contractId }: { clientId: string; contractId: string }) => ({ clientId, contractId });
  bb.onDispose(stopPdfReading);
  bb.rpc.register(defineRpcContract(payrollRpcSchemas), {
    "payroll.view": input => run(actor => payroll.view(selection(input), actor)),
    "payroll.previewImport": input => run(() => payroll.previewImport(input)),
    "payroll.applyImport": input => run(() => payroll.applyImport(input)),
    "payroll.mark": ({ operation, action, ...input }) => run(actor => payroll.mark(selection(input), operation, action, actor)),
  });
}
