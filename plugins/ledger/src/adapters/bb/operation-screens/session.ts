import type { LedgerScope } from "../access/index.ts";
import type { LedgerSession } from "../client/index.ts";
import { LedgerClientError } from "../client/errors.ts";

export type OperationTransport = {
  getSession: () => LedgerSession | null;
  call: (method: string, input?: object) => Promise<unknown>;
};

export function createOperationCall(transport: OperationTransport, session: LedgerSession, isMounted = () => true) {
  function check(scope: LedgerScope) {
    if (!isMounted() || transport.getSession() !== session || session.expiresAt <= Date.now()) {
      throw new LedgerClientError("session_ended");
    }
    if (!session.scopes.includes(scope)) throw new LedgerClientError("forbidden");
  }

  return async function call<T>(scope: LedgerScope, method: string, input: object = {}): Promise<T> {
    check(scope);
    try {
      return await transport.call(method, input) as T;
    } finally {
      check(scope);
    }
  };
}

export type OperationCall = ReturnType<typeof createOperationCall>;
