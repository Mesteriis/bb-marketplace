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
  /** When the owner's access ends; in trusted BB the client renews it, so it never ends for the screens. */
  readonly expiresAt: number;
  readonly scopes: readonly LedgerScope[];
  /** Trusted BB: the client renews the session by itself before it ends and after the plugin restarts. */
  readonly renewing?: true;
}

/** The trusted session's token was refused: enter again, quietly. */
class TrustedSessionLost extends Error {}

interface LedgerClientOptions<Contract extends PluginRpcContract> {
  pluginId: string;
  rpc: PluginRpcClient<Contract>;
  origin: string;
  fetch?: typeof globalThis.fetch;
  /** The pause between quiet re-entry attempts while BB restarts the plugin. */
  wait?: (ms: number) => Promise<void>;
}

const renewMarginMs = 60_000;
/** A renewed token's life by the local clock when the server's end reads as past (the clocks disagree). */
const skewedLifetimeMs = 4 * 60_000;

/** The token's end by the local clock: the server's end, or a safe lifetime from now when the clocks disagree. */
const localDeadline = (expiresAt: number) => expiresAt > Date.now() ? expiresAt : Date.now() + skewedLifetimeMs;
const retryDelay = (attempt: number) => Math.min(30_000, 500 * 2 ** attempt);

function isSecureOrigin(origin: string) {
  const url = URL.parse(origin);
  return url?.origin === origin && (url.protocol === "https:" || (
    url.protocol === "http:" && (
      url.hostname === "localhost" || url.hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(url.hostname)
    )
  ));
}

export function createLedgerClient<Contract extends PluginRpcContract = PluginRpcContract>(
  { pluginId, rpc, origin, fetch = globalThis.fetch,
    wait = ms => new Promise(resolve => setTimeout(resolve, ms)) }: LedgerClientOptions<Contract>,
) {
  const listeners = new Set<() => void>();
  /** `expires`: the token's own end; the snapshot's `expiresAt` is what the screens see. */
  let session: { token: string; expires: number; snapshot: LedgerSession } | null = null;
  let generation = 0;
  let trustedEntry: boolean | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let renewal: Promise<void> | null = null;
  let reconnecting = false;

  function notify() {
    for (const listener of listeners) listener();
  }

  function reset() {
    generation++;
    clearTimeout(expiry);
    renewal = null;
    const changed = !!session || reconnecting;
    session = null;
    reconnecting = false;
    if (changed) notify();
  }

  function setReconnecting(value: boolean) {
    if (reconnecting === value) return;
    reconnecting = value;
    notify();
  }

  /** A trusted session is renewed a minute (or half its life) before its token ends. */
  function scheduleRenewal(expires: number) {
    clearTimeout(expiry);
    const remaining = expires - Date.now();
    expiry = setTimeout(() => void renew().catch(() => undefined), Math.max(0, remaining - Math.min(renewMarginMs, remaining / 2)));
  }

  /**
   * Trusted BB: a new token through `/owner/enter` under the same snapshot, so screens and unsaved forms stay. Only
   * one renewal runs at a time; while BB restarts the plugin it retries with a growing pause and says so.
   */
  function renew(): Promise<void> {
    if (renewal) return renewal;
    const started = generation;
    const attempt = async () => {
      for (let tries = 0; ; tries++) {
        let response: Response | undefined;
        try {
          response = await post("enter");
        } catch {
          response = undefined;
        }
        if (started !== generation || !session) throw new LedgerClientError("session_ended");
        if (response?.status === 404) {
          // BB no longer trusts this window: the owner signs in as without trusted BB.
          trustedEntry = false;
          reset();
          throw new LedgerClientError("session_ended");
        }
        if (response?.ok) {
          const decoded = unlockedSession.safeParse(await response.json().catch(() => null));
          if (decoded.success) {
            const previous = session.token;
            const expires = localDeadline(decoded.data.expiresAt);
            session = { ...session, token: decoded.data.token, expires };
            scheduleRenewal(expires);
            setReconnecting(false);
            void revoke(previous).catch(() => undefined);
            return;
          }
        }
        setReconnecting(true);
        await wait(retryDelay(tries));
      }
    };
    const current = attempt().finally(() => { if (renewal === current) renewal = null; });
    renewal = current;
    return current;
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
    const { token, scopes } = granted;
    // Trusted BB renews by the local clock, so a server end that reads as past only means the clocks disagree.
    const expiresAt = action === "enter" ? localDeadline(granted.expiresAt) : granted.expiresAt;
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) throw new LedgerClientError("session_ended");
    trustedEntry = action === "enter";
    const snapshot: LedgerSession = Object.freeze(trustedEntry
      ? { expiresAt: Number.MAX_SAFE_INTEGER, scopes: Object.freeze(scopes), renewing: true as const }
      : { expiresAt, scopes: Object.freeze(scopes) });
    session = { token, expires: expiresAt, snapshot };
    if (trustedEntry) scheduleRenewal(expiresAt);
    else expiry = setTimeout(reset, remaining);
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
      if (trustedEntry === true) throw new TrustedSessionLost();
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
    requireCurrentSession(started);
    // Trusted BB: an ended or refused token is renewed quietly and the request repeated once.
    for (let attempt = 0; ; attempt++) {
      if (trustedEntry === true && session && session.expires <= Date.now()) await renew();
      requireCurrentSession(started);
      const token = session!.token;
      try {
        return await callWith(token, started, method, input);
      } catch (error) {
        if (!(error instanceof TrustedSessionLost)) throw error;
        if (attempt > 0) throw new LedgerClientError("session_ended");
        await renew();
        requireCurrentSession(started);
      }
    }
  }

  async function callWith<Method extends Extract<keyof Contract, string>>(
    token: string, started: number, method: Method, input?: PluginRpcCallArgs<Contract[Method]>[0] & object,
  ): Promise<PluginRpcResult<Contract[Method]>> {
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
    /** Trusted BB: the client is quietly entering again while BB restarts the plugin. */
    isReconnecting: () => reconnecting,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
