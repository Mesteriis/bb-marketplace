import type { ExperimentalPluginRpcHandlersWithContext } from "@get-bb/plugin-sdk";
import type { z } from "zod";
import type { Initiator } from "../../core/model.ts";
import { extensionRpcSchemas } from "../../core/wire/rpc.ts";
import type { ExtensionHost } from "./extension-host.ts";
import type { ExtensionStore } from "./extension-store.ts";
import { publicError, refusal } from "./rpc-handlers.ts";

function ownerOnly<Input, Result>(handle: (input: Input, signal: AbortSignal) => Result) {
  return async (input: Input, initiator: Initiator, signal: AbortSignal): Promise<Awaited<Result>> => {
    if (initiator.kind !== "owner") throw refusal("forbidden", "Команда доступна только владельцу");
    signal.throwIfAborted();
    return await handle(input, signal);
  };
}

export function createExtensionRpc(store: ExtensionStore, host: ExtensionHost, onChange?: () => void) {
  async function changed<T>(operation: Promise<T>): Promise<T> {
    const result = await operation;
    onChange?.();
    return result;
  }
  return {
    extension_list: ownerOnly(() => ({ extensions: store.list(), recovery: store.recoveryStatus() })),
    extension_inspect: ownerOnly(({ source }: z.output<Schemas["extension_inspect"]["input"]>, signal) => store.inspect(source, signal)),
    extension_install: ownerOnly((input: z.output<Schemas["extension_install"]["input"]>, signal) => changed(store.install(input, signal))),
    extension_enable: ownerOnly(({ id }: { id: string }) => changed(store.enable(id))),
    extension_disable: ownerOnly(({ id }: { id: string }) => changed(store.disable(id))),
    extension_remove: ownerOnly(async ({ id }: { id: string }) => {
      await changed(store.remove(id));
      return {};
    }),
    extension_update: ownerOnly(({ id, token }: z.output<Schemas["extension_update"]["input"]>, signal) =>
      changed(store.update(id, { token }, signal))),
    extension_rollback: ownerOnly(({ id }: { id: string }) => changed(store.rollback(id))),
    extension_confirm_modified: ownerOnly(({ id, reviewDigest }: z.output<Schemas["extension_confirm_modified"]["input"]>) =>
      changed(store.confirmModified(id, reviewDigest))),
    extension_journal: ownerOnly(({ id }: { id: string }) => ({ lines: host.journal(id), recovery: store.recoveryStatus() })),
    extension_retry_recovery: ownerOnly(() => ({ recovery: store.retryRecovery() })),
  };
}

type Schemas = typeof extensionRpcSchemas;
type Handlers = ExperimentalPluginRpcHandlersWithContext<Schemas>;

export function createExtensionRpcHandlers(rpc: ReturnType<typeof createExtensionRpc>): Handlers {
  const wrap = <M extends keyof Schemas>(method: M) => {
    const handle = rpc[method] as (input: z.output<Schemas[M]["input"]>, initiator: Initiator, signal: AbortSignal) => Promise<unknown>;
    return async (input: unknown, ctx: Parameters<Handlers[M]>[1]) => {
      // BB's client caller is the same transport boundary as S24 (profile RPC).
      if (ctx?.experimental_caller?.kind !== "client") throw refusal("forbidden", "Commander RPC requires an owner client");
      try {
        const parsed = extensionRpcSchemas[method].input.safeParse(input);
        if (!parsed.success) throw refusal("invalid", "Invalid Commander request");
        return await handle(parsed.data as z.output<Schemas[M]["input"]>, { kind: "owner" }, ctx.experimental_signal);
      } catch (error) {
        throw publicError(error);
      }
    };
  };
  return Object.fromEntries(Object.keys(rpc).map((method) => [method, wrap(method as keyof Schemas)])) as Handlers;
}
