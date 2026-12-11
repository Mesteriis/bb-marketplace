// The ZenMoney RPC (`bb` is scoped to the owner's archive right), the browser's return route and the hourly sync.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { AccountError } from "../../../core/accounts/model.ts";
import { zenmoneyRpcSchemas } from "../../../core/zenmoney/contract.ts";
import type { Actor } from "../../../core/registry/model.ts";
import { ZenmoneyStateError, type ZenmoneyConnection } from "./connection.ts";
import type { ZenmoneyService } from "./service.ts";
import type { ZenmoneyStore } from "./store.ts";
import { ZenmoneyError } from "./transport.ts";
import { ZenmoneyVaultUnavailable } from "./vault.ts";

export const callbackPath = "/zenmoney/callback";
export const syncSchedule = "0 * * * *";

export function registerZenmoney(bb: BbPluginApi, deps: {
  service: ZenmoneyService; connection: ZenmoneyConnection; store: ZenmoneyStore;
  resolveActor: () => Actor; session: () => string | undefined;
}) {
  const { service, connection, store, resolveActor } = deps;
  async function run<T>(action: (actor: Actor) => T | Promise<T>) {
    const actor = resolveActor();
    try {
      return await action(actor);
    } catch (error) {
      if (error instanceof AccountError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      if (error instanceof ZenmoneyStateError || error instanceof ZenmoneyError || error instanceof ZenmoneyVaultUnavailable) {
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: error.message });
      }
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(zenmoneyRpcSchemas), {
    "zenmoney.view": () => run(async () => {
      const view = service.view();
      return { ...view, status: { ...view.status, method: await connection.method() } };
    }),
    "zenmoney.saveApp": ({ consumerKey, consumerSecret }) => run(async actor => {
      await connection.saveApp(actor.id, consumerKey, consumerSecret);
      return { configured: true as const };
    }),
    "zenmoney.setRedirect": ({ redirectUri }) => run(actor => {
      connection.setRedirect(actor.id, redirectUri);
      return { redirectUri: connection.redirectUri() };
    }),
    "zenmoney.connect": () => run(actor => {
      const session = deps.session();
      if (!session) throw new ZenmoneyStateError("Сеанс владельца не найден.");
      return connection.connect(actor.id, session);
    }),
    "zenmoney.connectToken": ({ accessToken }) => run(async actor => {
      await connection.connectToken(actor.id, accessToken);
      return { connected: true as const };
    }),
    "zenmoney.disconnect": () => run(async actor => {
      await connection.disconnect(actor.id);
      return { connected: false as const };
    }),
    "zenmoney.sync": () => run(() => service.sync()),
    "zenmoney.previewMove": ({ zmAccount, account }) => run(() => service.previewMove(zmAccount, account)),
    "zenmoney.map": ({ zmAccount, account, move }) => run(actor => service.map(actor.id, zmAccount, account, move)),
    "zenmoney.resolve": ({ key, action, candidate }) => run(async actor => {
      // «Создать» for «в выписке нет»: what ZenMoney has now, not the stored copy (tails, money 3).
      if (service.createsMissing(key, action)) await service.sync();
      return service.resolve(actor.id, key, action, candidate);
    }),
    "zenmoney.answerOutside": ({ zmAccount, answer }) => run(actor => service.answerOutside(actor.id, zmAccount, answer)),
    "zenmoney.previewOutside": ({ zmAccount }) => run(() => service.previewOutside(zmAccount)),
    "zenmoney.applyOutside": ({ zmAccount, confirmation }) => run(actor => service.applyOutside(actor.id, zmAccount, confirmation)),
    "zenmoney.mapTag": ({ tag, category }) => run(actor => service.mapTag(actor.id, tag, category)),
  });
  // Comes from the owner's browser after ZenMoney's consent page: no Ledger session, the one-time `state` stands for it.
  bb.http.route("GET", callbackPath, context => connection.callback(new URL(context.req.url)), { auth: "none" });
  bb.background.schedule("zenmoney-sync", syncSchedule, async () => {
    const state = store.state();
    if (!state.connected || state.needsReconnect || service.running()) return;
    await service.sync().catch((error: unknown) => {
      // Fixed texts only: never an answer of ZenMoney, a key or a token.
      const known = error instanceof ZenmoneyStateError || error instanceof ZenmoneyError || error instanceof ZenmoneyVaultUnavailable;
      bb.log.warn(`Синхронизация ZenMoney: ${known ? error.message : "не выполнена."}`);
    });
  });
}
