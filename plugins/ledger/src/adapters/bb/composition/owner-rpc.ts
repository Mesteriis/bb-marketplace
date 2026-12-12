import { AsyncLocalStorage } from "node:async_hooks";
import {
  experimental_PluginRpcRefusal, type BbPluginApi, type ExperimentalPluginRpcHandlerContext,
  type PluginRpcContract,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { LedgerScope, registerLedgerAccess } from "../access/index.ts";
import { sessionRefusedMessage } from "../access/session-refusal.ts";

export function createOwnerRpc(bb: BbPluginApi, access: ReturnType<typeof registerLedgerAccess>,
  /** The stopwatch around every handler (`diagnostics/measure.ts`): by the method's name, without its input. */
  measure: <T>(name: string, call: () => T | Promise<T>) => Promise<T> = async (_name, call) => call()) {
  const active = new AsyncLocalStorage<{ token: string; context: ExperimentalPluginRpcHandlerContext }>();
  /** The plugin's own work outside any session (the warming of the read caches). */
  const ownWork = new AsyncLocalStorage<true>();
  const input = z.looseObject({ token: z.unknown().optional() });

  type InternalHandler = (value: unknown, context: ExperimentalPluginRpcHandlerContext) => unknown;
  const internal = new Map<string, { scope: LedgerScope; handle: InternalHandler }>();

  /** Before the handler: a refused session says the request did nothing, so the client may enter again and repeat it. */
  function beforeHandler(token: unknown, scope: LedgerScope) {
    try {
      access.requireScope(token, scope);
    } catch (error) {
      if (error instanceof experimental_PluginRpcRefusal && error.code === "forbidden") {
        throw new experimental_PluginRpcRefusal({ code: "forbidden", message: sessionRefusedMessage });
      }
      throw error;
    }
  }

  function scoped(scope: LedgerScope, internalMethod?: string): BbPluginApi {
    const register: BbPluginApi["rpc"]["register"] = (contract, handlers) => {
      for (const [name, method] of Object.entries(contract as PluginRpcContract)) {
        const handle = handlers[name] as (input: unknown, context: ExperimentalPluginRpcHandlerContext) => unknown;
        if (name === internalMethod) internal.set(name, { scope, handle });
        bb.rpc.register({ [name]: { input, output: method.output } }, {
          async [name]({ token, ...value }, context) {
            beforeHandler(token, scope);
            context.experimental_signal.throwIfAborted();
            const validation = await method.input["~standard"].validate(value);
            if (validation.issues) {
              throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Данные не прошли проверку." });
            }
            beforeHandler(token, scope);
            context.experimental_signal.throwIfAborted();
            // Once the handler has run its change stands: a session ended meanwhile does not turn it into a refusal.
            return active.run({ token: token as string, context }, () => measure(name, () => handle(validation.value, context)));
          },
        }, { experimental_discoverable: false });
      }
    };
    return { ...bb, rpc: { ...bb.rpc, register } };
  }

  return {
    scoped,
    token: () => active.getStore()?.token,
    /**
     * Runs the plugin's own work that counts what the owner reads: there is no session, and what a count takes by the
     * session's rights (the expenses a client owes) it takes in full — as the owner's session does. Nothing leaves the
     * server from here: what was counted is read later through a session, by its own rights.
     */
    asOwner<T>(run: () => T): T {
      return ownWork.run(true, run);
    },
    isOwnWork: () => ownWork.getStore() === true,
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
