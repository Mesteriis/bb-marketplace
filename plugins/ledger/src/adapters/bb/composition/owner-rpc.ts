import { AsyncLocalStorage } from "node:async_hooks";
import {
  experimental_PluginRpcRefusal, type BbPluginApi, type ExperimentalPluginRpcHandlerContext,
  type PluginRpcContract,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { LedgerScope, registerLedgerAccess } from "../access/index.ts";

export function createOwnerRpc(bb: BbPluginApi, access: ReturnType<typeof registerLedgerAccess>) {
  const active = new AsyncLocalStorage<{ token: string; context: ExperimentalPluginRpcHandlerContext }>();
  const input = z.looseObject({ token: z.unknown().optional() });

  type InternalHandler = (value: unknown, context: ExperimentalPluginRpcHandlerContext) => unknown;
  const internal = new Map<string, { scope: LedgerScope; handle: InternalHandler }>();

  function scoped(scope: LedgerScope, internalMethod?: string): BbPluginApi {
    const register: BbPluginApi["rpc"]["register"] = (contract, handlers) => {
      for (const [name, method] of Object.entries(contract as PluginRpcContract)) {
        const handle = handlers[name] as (input: unknown, context: ExperimentalPluginRpcHandlerContext) => unknown;
        if (name === internalMethod) internal.set(name, { scope, handle });
        bb.rpc.register({ [name]: { input, output: method.output } }, {
          async [name]({ token, ...value }, context) {
            access.requireScope(token, scope);
            context.experimental_signal.throwIfAborted();
            const validation = await method.input["~standard"].validate(value);
            if (validation.issues) {
              throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Данные не прошли проверку." });
            }
            access.requireScope(token, scope);
            context.experimental_signal.throwIfAborted();
            const result = await active.run({ token: token as string, context }, () => handle(validation.value, context));
            access.requireScope(token, scope);
            context.experimental_signal.throwIfAborted();
            return result;
          },
        }, { experimental_discoverable: false });
      }
    };
    return { ...bb, rpc: { ...bb.rpc, register } };
  }

  return {
    scoped,
    token: () => active.getStore()?.token,
    invoke(name: string, value: unknown, signal: AbortSignal) {
      const session = active.getStore();
      const entry = internal.get(name);
      if (!session || !entry) throw new Error("Серверный вызов Ledger недоступен.");
      access.requireScope(session.token, entry.scope);
      signal.throwIfAborted();
      return entry.handle(value, { ...session.context, experimental_signal: signal });
    },
  };
}
