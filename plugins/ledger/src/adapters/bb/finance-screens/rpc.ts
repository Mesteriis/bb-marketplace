import type { z } from "zod";
import type { LedgerScope } from "../access/index.ts";
import type { LedgerSession } from "../client/index.ts";
import { LedgerClientError } from "../client/errors.ts";

export interface FinanceClient {
  getSession(): LedgerSession | null;
  subscribe(listener: () => void): () => void;
  call(method: string, input: object): Promise<unknown>;
}

export function createFinanceRpc(client: FinanceClient, session: LedgerSession, scope: LedgerScope, current: () => boolean) {
  function check() {
    if (!current() || client.getSession() !== session || session.expiresAt <= Date.now()) {
      throw new LedgerClientError("session_ended");
    }
    if (!session.scopes.includes(scope)) throw new LedgerClientError("forbidden");
  }
  async function invoke<T>(method: string, input: object, output: z.ZodType<T>): Promise<T> {
    check();
    const response = await client.call(method, input).catch((error: unknown) => {
      check();
      throw error;
    });
    check();
    const parsed = output.safeParse(response);
    if (!parsed.success) throw new LedgerClientError("invalid_response");
    return parsed.data;
  }
  return Object.assign(invoke, { assertCurrent: check });
}

export type FinanceRpc = ReturnType<typeof createFinanceRpc>;

export function requireSelection(valid: boolean): asserts valid {
  if (!valid) throw new LedgerClientError("invalid");
}
