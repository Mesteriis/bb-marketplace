// P4-01c: узкий клиент RPC панели — всё, что `src/ui` знает о транспорте. SDK сюда не входит: `useRpc()` отдаёт подходящий
// объект, подставляет его `app.tsx`. Порты карточек лежат рядом, каждый своим файлом.
// Правило клиента (D914): нет ответа — сеть, тайм-аут, бросок, чужая форма — значит результат не подтверждён; повторяет
// тот, кто отправлял, с прежним `command_id`.
import { useRef, useState } from "react";
import type { OwnerProof } from "../../core/application/assurance/owner-proof.ts";
import { isStoredResult, type Result } from "../../core/application/result.ts";
import type { SignedCommand } from "../owner/sign-approval.ts";

export interface PanelRpc {
  call(method: string, input?: unknown): Promise<unknown>;
}

export const RPC_TIMEOUT_MS = 30_000;
/** Команда, перед которой сервер держит окно Mac до двух минут (D1204), ждётся дольше. */
export const PRESENCE_TIMEOUT_MS = 130_000;

/** Ответ сервера как есть либо `replied: false`. Причина не выносится: в тексте сбоя могло бы оказаться отправленное. */
export async function ask(rpc: PanelRpc, method: string, input: unknown, wait: number = RPC_TIMEOUT_MS): Promise<{ readonly replied: true; readonly value: unknown } | { readonly replied: false }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("rpc_timeout")), wait);
  });
  try {
    return { replied: true, value: await Promise.race([rpc.call(method, input), late]) };
  } catch {
    return { replied: false };
  } finally {
    clearTimeout(timer);
  }
}

/** Ответ вспомогательного RPC (`{ ok: … }`); без него — бросок без подробностей. */
export async function answered<T extends { readonly ok: boolean }>(rpc: PanelRpc, method: string, input: unknown, wait?: number): Promise<T> {
  const reply = await ask(rpc, method, input, wait);
  const value = reply.replied ? (reply.value as { ok?: unknown } | null | undefined) : undefined;
  if (typeof value?.ok !== "boolean") throw new Error("no_reply");
  return value as T;
}

const NO_REPLY: Result = {
  status: "unknown", entity_refs: [], event_id: null,
  error: { code: "no_reply", i18n_key: "owner.error.no_reply", params: {}, retryable: true },
};

/** Команда каталога: конверт без имени в теле; канал и вид субъекта сервер берёт у транспорта (P3B-05d). */
export async function sendCommand(rpc: PanelRpc, command: SignedCommand, proof: OwnerProof | undefined): Promise<Result> {
  const { command_id, name, scope, payload, expected_rev } = command;
  const body = {
    command_id, scope, payload,
    ...(expected_rev === undefined ? {} : { expected_rev }),
    ...(proof === undefined ? {} : { owner_proof: proof }),
  };
  const reply = await ask(rpc, name, body, name === "task.accept" ? PRESENCE_TIMEOUT_MS : RPC_TIMEOUT_MS);
  return reply.replied && isStoredResult(reply.value) ? reply.value : NO_REPLY;
}

/** Один объект на всё время жизни панели поверх клиента, который хост может пересоздавать на каждом рендере. */
export function useStableRpc(client: PanelRpc): PanelRpc {
  const latest = useRef(client);
  latest.current = client;
  const [stable] = useState<PanelRpc>(() => ({ call: (method, input) => latest.current.call(method, input) }));
  return stable;
}
