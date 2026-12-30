// `view.diagnostics` своего узла: его читают шапка (состояние запуска и удержание), раздел «Диагностика» и раздел «Агенты»
// (хосты). Узел берёт сам сервер: до `node.admit_local` строки узла в реестре нет и доска его не называет (D1092).
import type { PanelRpc } from "./panel-rpc.ts";
import { read } from "./read.ts";

export interface OwnDiagnostics {
  /** Идентификатор своего узла из того же чтения; не назван — отказ. */
  node(): Promise<string>;
  read(): Promise<unknown>;
}

export function ownDiagnostics(rpc: PanelRpc): OwnDiagnostics {
  const load = () => read<unknown>(rpc, "view.diagnostics", {});
  const node = async (): Promise<string> => {
    const id = ((await load()) as { node?: { nodeId?: unknown } | null } | null)?.node?.nodeId;
    if (typeof id !== "string" || id === "") throw new Error("no_local_node");
    return id;
  };
  return { node, read: load };
}
