// The `command_id` of one request (D897, D908): made once per request and kept until the server has settled it.
import type { Result } from "../core/application/result.ts";
import { encodeUuidV7 } from "../core/domain/ids.ts";

export function newCommandId(): string {
  const made = encodeUuidV7(Date.now(), crypto.getRandomValues(new Uint8Array(10)));
  if (!made.ok) throw new Error(made.error.message);
  return made.value;
}

/**
 * Has the server settled this id (ADR-0006 §1)? It keeps a success and a final refusal (`retryable: false`): the same id
 * would only get the same answer, so another attempt needs a new one. A temporary refusal (`retryable: true`, such as
 * `storage_busy` or `not_ready`) and an unknown outcome are not kept — the id stays. It also stays after `command_id_reused`: an
 * earlier command under this id may have been executed (D914).
 */
export const commandIdSpent = ({ status, error }: Pick<Result, "status" | "error">): boolean =>
  status === "ok" || status === "accepted_pending" || (status !== "unknown" && error?.retryable === false && error.code !== "command_id_reused");

/**
 * One `command_id` per set of values, kept by a port for as long as the plugin lives: a form that was closed and filled in
 * again with the same values repeats the same command (D914, D1051). `drop` once the server has settled it.
 */
export function commandIds() {
  const ids = new Map<string, string>();
  return {
    of(values: unknown, proposed?: string): string {
      const key = JSON.stringify(values);
      const id = ids.get(key) ?? proposed ?? newCommandId();
      ids.set(key, id);
      return id;
    },
    drop: (values: unknown) => void ids.delete(JSON.stringify(values)),
  };
}
