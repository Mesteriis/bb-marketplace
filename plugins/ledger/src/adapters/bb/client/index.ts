import type { PluginRpcClient, PluginRpcContract, PluginRpcCallArgs, PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { z } from "zod";
import type { LedgerScope } from "../access/index.ts";
import { experimental_PluginRpcCallError } from "@get-bb/plugin-sdk/app";
import { sessionRefusedMessage } from "../access/session-refusal.ts";
import { LedgerClientError, rpcError, unlockError } from "./errors.ts";

import { createInFlight } from "./in-flight.ts";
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

/**
 * The trusted session's token was refused. `notRun`: the server refused it before the handler, so the request did
 * nothing and may be repeated after a quiet entry; otherwise its outcome is unknown and it is not repeated.
 */
class TrustedSessionLost extends Error {
  readonly notRun: boolean;

  constructor(notRun: boolean) {
    super("Trusted session lost");
    this.notRun = notRun;
  }
}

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
/** How long requests wait for BB to answer again before they give up with a clear message. */
const reconnectLimitMs = 120_000;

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
  const inFlight = createInFlight();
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
   * Trusted BB: a new token through `/owner/enter` under the same snapshot, so screens and unsaved forms stay. The
   * previous token stays valid until its own end: a request in flight with it still completes. `refused`: the token
   * a request was refused with — when another request already replaced it there is nothing to renew. One renewal runs
   * at a time; while BB restarts the plugin it retries with a growing pause, says so, and gives up after two minutes.
   */
  function renew(refused?: string): Promise<void> {
    if (refused !== undefined && session && session.token !== refused) return Promise.resolve();
    if (renewal) return renewal;
    const started = generation;
    const attempt = async () => {
      let waited = 0;
      for (let tries = 0; ; tries++) {
        if (started !== generation || !session) throw new LedgerClientError("session_ended");
        let response: Response | undefined;
        try {
          response = await post("enter");
        } catch {
          response = undefined;
        }
        const decoded = response?.ok ? unlockedSession.safeParse(await response.json().catch(() => null)) : undefined;
        if (started !== generation || !session) {
          // Reset while entering: the token issued now belongs to no session.
          if (decoded?.success) void revoke(decoded.data.token).catch(() => undefined);
          throw new LedgerClientError("session_ended");
        }
        if (response?.status === 404) {
          // BB no longer trusts this window: the owner signs in as without trusted BB.
          trustedEntry = false;
          reset();
          throw new LedgerClientError("session_ended");
        }
        if (decoded?.success) {
          const expires = localDeadline(decoded.data.expiresAt);
          session = { ...session, token: decoded.data.token, expires };
          scheduleRenewal(expires);
          setReconnecting(false);
          return;
        }
        const delay = retryDelay(tries);
        if (waited + delay > reconnectLimitMs) {
          setReconnecting(false);
          throw new LedgerClientError("reconnect_failed");
        }
        setReconnecting(true);
        waited += delay;
        await wait(delay);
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

  /** Whether the server still knows the token; anything but yes or no is an error. */
  async function sessionValid(token: string, started: number) {
    let confirmation: Response;
    try {
      confirmation = await post("session", token);
    } catch (error) {
      requireCurrentSession(started);
      throw error;
    }
    requireCurrentSession(started);
    if (confirmation.status === 401 || confirmation.status === 403) return false;
    if (confirmation.status !== 204) throw new LedgerClientError("operation_failed");
    return true;
  }

  /** Signing in with a key: a token the server no longer knows ends the session. */
  async function confirmSession(token: string, started: number) {
    if (await sessionValid(token, started)) return;
    reset();
    throw new LedgerClientError("session_ended");
  }

  async function call<Method extends Extract<keyof Contract, string>>(
    method: Method,
    input?: PluginRpcCallArgs<Contract[Method]>[0] & object,
  ): Promise<PluginRpcResult<Contract[Method]>> {
    const started = generation;
    requireCurrentSession(started);
    // Trusted BB: a request the server refused before running it is repeated once after a quiet entry. A request it
    // may have run is never repeated: the owner sees that its outcome is unknown.
    for (let attempt = 0; ; attempt++) {
      if (trustedEntry === true && session && session.expires <= Date.now()) await renew(session.token);
      requireCurrentSession(started);
      const token = session!.token;
      try {
        return await callWith(token, started, method, input);
      } catch (error) {
        if (!(error instanceof TrustedSessionLost)) throw error;
        if (!error.notRun) {
          void renew(token).catch(() => undefined);
          throw new LedgerClientError("outcome_unknown");
        }
        if (attempt > 0) throw new LedgerClientError("session_ended");
        await renew(token);
        requireCurrentSession(started);
      }
    }
  }

  async function callWith<Method extends Extract<keyof Contract, string>>(
    token: string, started: number, method: Method, input?: PluginRpcCallArgs<Contract[Method]>[0] & object,
  ): Promise<PluginRpcResult<Contract[Method]>> {
    const trusted = trustedEntry === true;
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
        const notRun = error instanceof experimental_PluginRpcCallError && error.message === sessionRefusedMessage;
        if (trusted && notRun) throw new TrustedSessionLost(true);
        if (trusted) {
          if (!await sessionValid(token, started)) throw new TrustedSessionLost(false);
        } else {
          await confirmSession(token, started);
        }
        requireCurrentSession(started);
      }
      throw safe;
    }
    requireCurrentSession(started);
    if (trusted) {
      // The request ran and answered: its result stands even when the token has ended since; the next one renews.
      if (!await sessionValid(token, started)) void renew(token).catch(() => undefined);
    } else {
      await confirmSession(token, started);
    }
    requireCurrentSession(started);
    return result;
  }

  return {
    unlock, enter: () => authenticate("enter"), logout, reset,
    call: ((method, input) => inFlight.track(() => call(method, input))) as typeof call,
    /** The requests in flight, for the shell's «Обновляется…». */
    inFlight: { count: inFlight.count, subscribe: inFlight.subscribe },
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
