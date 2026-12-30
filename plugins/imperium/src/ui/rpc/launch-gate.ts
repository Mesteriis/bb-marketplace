// `view.launch_gate` (T1529): допуск пуска задачи — его читают кнопка шага и шапка.
import type { S1Port } from "../ports.ts";
import type { PanelRpc } from "./panel-rpc.ts";
import { read } from "./read.ts";

export const launchGate = (rpc: PanelRpc): S1Port["launchGate"] => (taskId) =>
  read<NonNullable<Awaited<ReturnType<S1Port["launchGate"]>>>>(rpc, "view.launch_gate", { taskId });
