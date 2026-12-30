// P4-01c, T1558: спросил ли сервер что-то — оболочка ждёт этого ответа перед первым чтением. Самой настройки здесь больше нет.
import type { OwnerSetupPort } from "../ports.ts";
import { sessionContext } from "./owner-session.ts";
import type { PanelRpc } from "./panel-rpc.ts";

export const ownerSetupPort = (rpc: PanelRpc): OwnerSetupPort => ({ context: () => sessionContext(rpc) });
