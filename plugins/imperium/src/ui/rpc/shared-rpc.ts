// Один клиент на плагин. BB монтирует шапку, тело панели и правые вкладки разными деревьями, а порт нужен один
// (D774, п. 4): каждый компонент на рендере передаёт свой `useRpc()`, вызов идёт через последний переданный.
import type { PanelRpc } from "./panel-rpc.ts";

export function createSharedRpc(): { readonly rpc: PanelRpc; use(client: PanelRpc): void } {
  let latest: PanelRpc | undefined;
  return {
    rpc: {
      call: (method, input) => (latest === undefined ? Promise.reject(new Error("no_client")) : latest.call(method, input)),
    },
    use: (client) => {
      latest = client;
    },
  };
}
