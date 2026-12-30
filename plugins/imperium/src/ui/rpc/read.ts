// P4-04b: чтение панели `{ ok, value }`. Отказ и потерянный ответ — отклонённое обещание с кодом, без подробностей.
import { answered, type PanelRpc } from "./panel-rpc.ts";

export async function read<T>(rpc: PanelRpc, method: string, input: unknown = {}, wait?: number): Promise<T> {
  const reply = await answered<{ readonly ok: boolean; readonly value?: T; readonly code?: string }>(rpc, method, input, wait);
  if (!reply.ok || reply.value === undefined) throw new Error(reply.code ?? "no_reply");
  return reply.value;
}
