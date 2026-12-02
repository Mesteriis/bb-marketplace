import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";

const ledgerScopes = ["registry", "expenses", "time", "archive", "git-backup", "telegram"] as const;
export type LedgerScope = typeof ledgerScopes[number];

export interface LedgerOwnerVerifier {
  readonly sha256: string;
  readonly scopes: readonly LedgerScope[];
}

interface TelegramThread {
  readonly projectId: string;
  readonly threadId: string;
}

interface Session {
  readonly expiresAt: number;
  readonly scopes: ReadonlySet<LedgerScope>;
  telegramThread?: TelegramThread;
}

const sessionLifetimeMs = 5 * 60_000;
const maxSessions = 32;
const unlockWindowMs = 60_000;
const maxUnlockFailures = 5;
// Canonical unpadded base64url for 32 bytes.
const bearerFormat = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const noStore = { "cache-control": "no-store" };

function digest(value: string) {
  return createHash("sha256").update(value, "ascii").digest();
}

function bearer(header: string | undefined) {
  const match = header?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i);
  return match?.[1];
}

function refuse(): never {
  throw new experimental_PluginRpcRefusal({ code: "forbidden", message: "Требуется действующий доступ к Ledger." });
}

function refuseUnlock() {
  return Response.json({ error: "forbidden" }, { status: 403, headers: noStore });
}

export function registerLedgerAccess(bb: Pick<BbPluginApi, "http" | "onDispose">, verifier?: LedgerOwnerVerifier, trustBb = false) {
  const scopes = new Set(trustBb ? ledgerScopes : verifier?.scopes);
  const expected = verifier && /^[0-9a-f]{64}$/.test(verifier.sha256)
    && scopes.size > 0 && [...scopes].every(scope => ledgerScopes.includes(scope))
    ? Buffer.from(verifier.sha256, "hex")
    : undefined;
  const sessions = new Map<string, Session>();
  let disposed = false;
  let unlockFailures = 0;
  let unlockWindowEndsAt = 0;

  function findSession(token: unknown) {
    if (disposed || typeof token !== "string" || !bearerFormat.test(token)) return;
    const key = digest(token).toString("hex");
    const session = sessions.get(key);
    if (!session) return;
    if (session.expiresAt > Date.now()) return { key, session };
    sessions.delete(key);
  }

  function requireSession(token: unknown, scope: LedgerScope) {
    const session = findSession(token)?.session;
    if (!session?.scopes.has(scope)) refuse();
    return session;
  }

  function revokeAll() {
    sessions.clear();
  }

  bb.onDispose(() => {
    disposed = true;
    revokeAll();
  });

  function issueSession(now: number) {
    for (const [key, session] of sessions) {
      if (session.expiresAt <= now) sessions.delete(key);
    }
    if (sessions.size >= maxSessions) {
      return Response.json({ error: "too_many_sessions" }, { status: 429, headers: noStore });
    }

    const token = randomBytes(32).toString("base64url");
    const expiresAt = now + sessionLifetimeMs;
    sessions.set(digest(token).toString("hex"), { expiresAt, scopes });
    return Response.json({ token, expiresAt, scopes: [...scopes] }, { headers: noStore });
  }

  bb.http.route("POST", "/owner/enter", context => {
    const peer: unknown = context.get("bbTrustedRemoteAddress");
    const origin = context.req.header("origin");
    const target = new URL(context.req.url);
    const loopback = /^(?:::ffff:)?127(?:\.\d{1,3}){3}$/;
    const localPeer = typeof peer === "string" && (peer === "::1" || loopback.test(peer));
    const localTarget = target.hostname === "localhost" || target.hostname === "[::1]" || loopback.test(target.hostname);
    if (!trustBb || disposed || !localPeer || !localTarget || origin !== target.origin) {
      return new Response(null, { status: 404, headers: noStore });
    }
    return issueSession(Date.now());
  }, { auth: "local" });

  bb.http.route("POST", "/owner/unlock", context => {
    if (trustBb || disposed || !expected) return refuseUnlock();

    const now = Date.now();
    if (now >= unlockWindowEndsAt) unlockFailures = 0;
    if (unlockFailures >= maxUnlockFailures) {
      return Response.json({ error: "too_many_unlock_attempts" }, {
        status: 429,
        headers: { ...noStore, "retry-after": String(Math.ceil((unlockWindowEndsAt - now) / 1_000)) },
      });
    }

    const credential = bearer(context.req.header("authorization"));
    if (!credential || !bearerFormat.test(credential) || !timingSafeEqual(expected, digest(credential))) {
      if (unlockFailures === 0) unlockWindowEndsAt = now + unlockWindowMs;
      unlockFailures += 1;
      return refuseUnlock();
    }

    return issueSession(now);
  }, { auth: "local" });

  bb.http.route("POST", "/owner/session", context => {
    const active = findSession(bearer(context.req.header("authorization")));
    return new Response(null, { status: active ? 204 : 403, headers: noStore });
  }, { auth: "local" });

  bb.http.route("POST", "/owner/revoke", context => {
    const entry = findSession(bearer(context.req.header("authorization")));
    if (entry) sessions.delete(entry.key);
    return new Response(null, { status: 204, headers: noStore });
  }, { auth: "local" });

  return {
    requireScope(token: unknown, scope: LedgerScope): void {
      requireSession(token, scope);
    },

    allowTelegramThread(token: unknown, { projectId, threadId }: TelegramThread): void {
      const session = requireSession(token, "telegram");
      if (!projectId.trim() || !threadId.trim()) refuse();
      const bound = session.telegramThread;
      if (bound && (bound.projectId !== projectId || bound.threadId !== threadId)) refuse();
      session.telegramThread = { projectId, threadId };
    },

    allowsTelegramThread(token: unknown, scope: TelegramThread & { signal: AbortSignal }): boolean {
      const session = findSession(token)?.session;
      return !scope.signal.aborted && session?.scopes.has("telegram") === true
        && session.telegramThread?.projectId === scope.projectId && session.telegramThread.threadId === scope.threadId;
    },

    revokeAll,
  };
}
