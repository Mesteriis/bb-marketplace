import type { PluginRpcClient, PluginRpcContract, PluginRpcCallArgs, PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import type { LedgerScope } from "../access/index.ts";
import { LedgerClientError, rpcError, unlockError } from "./errors.ts";

export { LedgerClientError } from "./errors.ts";

const scopeSchema = z.enum({
  registry: "registry",
  expenses: "expenses",
  time: "time",
  archive: "archive",
  "git-backup": "git-backup",
  telegram: "telegram",
} satisfies { [Scope in LedgerScope]: Scope });

const unlockedSession = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/),
  expiresAt: z.number().int().positive(),
  scopes: z.array(scopeSchema).min(1),
});

export interface LedgerSession {
  readonly expiresAt: number;
  readonly scopes: readonly LedgerScope[];
}

interface LedgerClientOptions<Contract extends PluginRpcContract> {
  pluginId: string;
  rpc: PluginRpcClient<Contract>;
  origin: string;
  fetch?: typeof globalThis.fetch;
}

function isSecureOrigin(origin: string) {
  const url = URL.parse(origin);
  return url?.origin === origin && (url.protocol === "https:" || (
    url.protocol === "http:" && (
      url.hostname === "localhost" || url.hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(url.hostname)
    )
  ));
}

export function createLedgerClient<Contract extends PluginRpcContract = PluginRpcContract>(
  { pluginId, rpc, origin, fetch = globalThis.fetch }: LedgerClientOptions<Contract>,
) {
  const listeners = new Set<() => void>();
  let session: { token: string; snapshot: LedgerSession } | null = null;
  let generation = 0;
  let trustedEntry: boolean | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function notify() {
    for (const listener of listeners) listener();
  }

  function reset() {
    generation++;
    clearTimeout(expiry);
    if (!session) return;
    session = null;
    notify();
  }

  function currentSession() {
    if (session && session.snapshot.expiresAt <= Date.now()) reset();
    return session;
  }

  async function post(action: "enter" | "unlock" | "revoke" | "session", bearer?: string) {
    if (!isSecureOrigin(origin)) throw new LedgerClientError("transport_error");
    try {
      return await fetch(`${origin}/api/v1/plugins/${encodeURIComponent(pluginId)}/http/owner/${action}`, {
        method: "POST",
        headers: { ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }), "content-type": "application/json" },
        credentials: "same-origin",
        mode: "same-origin",
        cache: "no-store",
        redirect: "error",
        body: "{}",
      });
    } catch {
      throw new LedgerClientError("transport_error");
    }
  }

  async function revoke(token: string) {
    const response = await post("revoke", token);
    if (response.status === 204) return;
    if (response.status === 401 || response.status === 403) throw new LedgerClientError("forbidden");
    throw new LedgerClientError("operation_failed");
  }

  async function authenticate(action: "enter" | "unlock", credential?: string): Promise<LedgerSession | null> {
    const previous = currentSession()?.token;
    const attempt = generation + 1;
    reset();

    let granted: z.infer<typeof unlockedSession>;
    try {
      if (previous) await revoke(previous);
      if (attempt !== generation) throw new LedgerClientError("session_ended");
      const response = await post(action, credential);
      if (action === "enter" && response.status === 404) {
        if (attempt !== generation) throw new LedgerClientError("session_ended");
        trustedEntry = false;
        return null;
      }
      if (!response.ok) throw await unlockError(response);
      const decoded = unlockedSession.safeParse(await response.json().catch(() => null));
      if (!decoded.success) throw new LedgerClientError("invalid_response");
      granted = decoded.data;
    } catch (error) {
      if (attempt !== generation) throw new LedgerClientError("session_ended");
      throw error;
    }

    if (attempt !== generation) {
      // The server might have issued a session before the owner left or started a new login.
      void revoke(granted.token).catch(() => undefined);
      throw new LedgerClientError("session_ended");
    }
    const { token, expiresAt, scopes } = granted;
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) throw new LedgerClientError("session_ended");
    const snapshot = Object.freeze({ expiresAt, scopes: Object.freeze(scopes) });
    trustedEntry = action === "enter";
    session = { token, snapshot };
    expiry = setTimeout(reset, remaining);
    notify();
    return snapshot;
  }

  async function unlock(credential: string) {
    const granted = await authenticate("unlock", credential);
    if (!granted) throw new LedgerClientError("invalid_response");
    return granted;
  }

  async function logout() {
    const token = currentSession()?.token;
    reset();
    if (token) await revoke(token);
  }

  function requireCurrentSession(started: number) {
    const active = currentSession();
    if (!active || generation !== started) throw new LedgerClientError("session_ended");
    return active;
  }

  async function confirmSession(token: string, started: number) {
    let confirmation: Response;
    try {
      confirmation = await post("session", token);
    } catch (error) {
      requireCurrentSession(started);
      throw error;
    }
    requireCurrentSession(started);
    if (confirmation.status === 401 || confirmation.status === 403) {
      reset();
      throw new LedgerClientError("session_ended");
    }
    if (confirmation.status !== 204) throw new LedgerClientError("operation_failed");
  }

  async function call<Method extends Extract<keyof Contract, string>>(
    method: Method,
    input?: PluginRpcCallArgs<Contract[Method]>[0] & object,
  ): Promise<PluginRpcResult<Contract[Method]>> {
    const started = generation;
    const { token } = requireCurrentSession(started);

    let result: PluginRpcResult<Contract[Method]>;
    try {
      // Ledger adds the token to the payload server-side contracts otherwise describe.
      const payload: Record<string, unknown> = { ...input, token };
      // BB validates the object before serialization. Omit unset optional RPC fields.
      for (const key of Object.keys(payload)) {
        if (payload[key] === undefined) delete payload[key];
      }
      const args = [payload] as PluginRpcCallArgs<Contract[Method]>;
      result = await rpc.call(method, ...args);
    } catch (error) {
      requireCurrentSession(started);
      const safe = rpcError(error);
      if (safe.code === "forbidden") {
        await confirmSession(token, started);
        requireCurrentSession(started);
      }
      throw safe;
    }
    requireCurrentSession(started);
    await confirmSession(token, started);
    requireCurrentSession(started);
    return result;
  }

  return {
    unlock, enter: () => authenticate("enter"), logout, reset, call,
    getTrustedEntry: () => trustedEntry,
    getSession: () => session?.snapshot ?? null,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
