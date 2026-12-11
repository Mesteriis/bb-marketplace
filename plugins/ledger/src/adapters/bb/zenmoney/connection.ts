// The owner's ZenMoney connection: the application's key, the authorization code flow with a one-time `state`, and the
// tokens with their refresh. A refused refresh asks the owner to connect again; the data stays as it is.
import { randomBytes } from "node:crypto";
import { authorizeUrl, checkRedirectUri, diffRequest, refreshForm, tokenForm, tokenResponse } from "../../../core/zenmoney/api.ts";
import type { ZenmoneyStore } from "./store.ts";
import { ZenmoneyError, type ZenmoneyTransport } from "./transport.ts";
import type { ZenmoneyToken, ZenmoneyVault } from "./vault.ts";

export const stateLifetimeMs = 10 * 60_000;
export const refreshAheadMs = 10 * 60_000;
export const reconnectMessage = "Нужно переподключить ZenMoney.";
export const newTokenMessage = "ZenMoney не принял токен доступа: вставьте новый токен.";
export const wrongTokenMessage = "ZenMoney не принял токен: проверьте его и вставьте снова.";

export class ZenmoneyStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZenmoneyStateError";
  }
}

const page = (title: string, text: string, status: number) => new Response(
  `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<title>${title}</title><body style="font: 15px system-ui; margin: 48px auto; max-width: 480px; padding: 0 16px">` +
  `<h1 style="font-size: 20px">${title}</h1><p>${text}</p></body></html>`, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store, max-age=0", pragma: "no-cache",
      "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "x-frame-options": "DENY",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    },
  });
const refused = () => page("Подключить ZenMoney не удалось", "Ссылка устарела или уже использована. Вернитесь в Ledger и нажмите «Подключить ZenMoney» ещё раз.", 400);
const failed = () => page("Подключить ZenMoney не удалось", "ZenMoney не выдал доступ. Вернитесь в Ledger и попробуйте ещё раз.", 502);

/** A ready personal token: no refresh token and no expiry (as `connectToken` keeps it); otherwise the OAuth flow's. */
const wayOf = (token: ZenmoneyToken) => token.refresh === null && token.expiresAt === null ? "token" as const : "oauth" as const;

export function createZenmoneyConnection(deps: {
  /** Ledger's own callback route: the default return address. */
  store: ZenmoneyStore; vault: ZenmoneyVault; transport: ZenmoneyTransport; redirectUri: string;
  /** Whether the owner session that asked for a `state` is still open. */
  sessionAlive(session: string): boolean;
  now?: () => number; warn?(message: string): void;
}) {
  const { store, vault, transport } = deps;
  const now = deps.now ?? Date.now;
  /** Each state keeps the return address it was issued with: the code exchange must repeat it exactly. */
  const pending = new Map<string, { session: string; expiresAt: number; redirectUri: string }>();
  const redirectUri = () => store.state().redirectUri ?? deps.redirectUri;

  function tokenOf(answer: unknown, previous: ZenmoneyToken | null): ZenmoneyToken {
    const parsed = tokenResponse.safeParse(answer);
    if (!parsed.success) throw new ZenmoneyError("invalid");
    const { access_token, refresh_token, expires_in } = parsed.data;
    return { access: access_token, refresh: refresh_token ?? previous?.refresh ?? null,
      expiresAt: expires_in === undefined ? null : now() + expires_in * 1000 };
  }

  async function refresh(current: ZenmoneyToken): Promise<ZenmoneyToken> {
    // A ready personal token has nothing to refresh with: the owner pastes a new one. The way is what the owner did (the
    // journal); the token's shape only when the journal says nothing.
    if ((store.connectionWay() ?? wayOf(current)) === "token") {
      store.setState({ needsReconnect: true, lastError: newTokenMessage });
      throw new ZenmoneyStateError(newTokenMessage);
    }
    const app = await vault.app();
    if (!current.refresh || !app) {
      store.setState({ needsReconnect: true, lastError: reconnectMessage });
      throw new ZenmoneyStateError(reconnectMessage);
    }
    let answer: unknown;
    try {
      answer = await transport.token(refreshForm({ clientId: app.key, clientSecret: app.secret, refreshToken: current.refresh }));
    } catch (error) {
      if (error instanceof ZenmoneyError && (error.failure === "rejected" || error.failure === "refused")) {
        store.setState({ needsReconnect: true, lastError: reconnectMessage });
        throw new ZenmoneyStateError(reconnectMessage);
      }
      throw error;
    }
    const next = tokenOf(answer, current);
    await vault.putToken(next);
    return next;
  }

  return {
    /**
     * How Ledger is connected: what the owner did, from the journal — no Vault read (tails, money 3; the state row keeps no
     * new field — build 83de1809 reads it strictly). Only when the journal says nothing, from the Vault's token: a ready
     * personal token has neither a refresh token nor an expiry. `null` — no token, or the Vault is shut.
     */
    async method(): Promise<"oauth" | "token" | null> {
      const way = store.connectionWay();
      if (way !== undefined) return way;
      try {
        const current = await vault.token();
        return current ? wayOf(current) : null;
      } catch {
        return null;
      }
    },
    callbackUri: deps.redirectUri,
    redirectUri,
    /** The address as registered with ZenMoney, or `null` for Ledger's own route. */
    setRedirect(actor: string, value: string | null) {
      const checked = value === null ? null : checkRedirectUri(value);
      if (value !== null && checked === null) {
        throw new ZenmoneyStateError("Адрес возврата: https, или http только на 127.0.0.1 и localhost; без «#», до 500 знаков.");
      }
      store.setState({ redirectUri: checked === deps.redirectUri ? null : checked });
      store.record(actor, "setRedirect", { custom: checked !== null });
    },
    async saveApp(actor: string, key: string, secret: string) {
      await vault.putApp({ key, secret });
      store.setState({ configured: true });
      store.record(actor, "saveApp", {});
    },
    /** A one-time `state` bound to the owner session, and the address to open in the browser. */
    async connect(actor: string, session: string) {
      const app = await vault.app();
      if (!app) throw new ZenmoneyStateError("Сначала сохраните ключ и секрет приложения ZenMoney.");
      const at = now();
      // A new connection makes every earlier consent link useless.
      pending.clear();
      const state = randomBytes(32).toString("base64url");
      const address = redirectUri();
      pending.set(state, { session, expiresAt: at + stateLifetimeMs, redirectUri: address });
      store.record(actor, "connect", {});
      return { url: authorizeUrl({ clientId: app.key, redirectUri: address, state }) };
    },
    /** `GET /zenmoney/callback` from the owner's browser. */
    async callback(url: URL): Promise<Response> {
      const state = url.searchParams.get("state") ?? "";
      const entry = pending.get(state);
      pending.delete(state);
      if (!entry || entry.expiresAt <= now() || !deps.sessionAlive(entry.session)) return refused();
      const code = url.searchParams.get("code");
      if (!code || code.length > 2048) return refused();
      try {
        const app = await vault.app();
        if (!app) return failed();
        const token = tokenOf(await transport.token(tokenForm({ clientId: app.key, clientSecret: app.secret, code, redirectUri: entry.redirectUri })), null);
        await vault.putToken(token);
        store.setState({ connected: true, needsReconnect: false, lastError: null });
        store.record("ledger-owner", "connected", {});
        return page("ZenMoney подключён", "Вернитесь в Ledger: синхронизация доступна в разделе «ZenMoney».", 200);
      } catch (error) {
        deps.warn?.(`ZenMoney не подключён: ${error instanceof ZenmoneyError ? error.message : "ошибка обмена кода."}`);
        return failed();
      }
    },
    /**
     * A ready personal access token: one `/v8/diff` with timestamps only (now — nothing comes back) checks it; then it is
     * kept in the Vault without expiry or refresh. A refused token keeps nothing; the token is never said in an error.
     */
    async connectToken(actor: string, access: string) {
      const at = Math.floor(now() / 1000);
      try {
        await transport.diff(access, { ...diffRequest(at, now()), serverTimestamp: at });
      } catch (error) {
        if (error instanceof ZenmoneyError && (error.failure === "rejected" || error.failure === "refused")) throw new ZenmoneyStateError(wrongTokenMessage);
        throw error;
      }
      pending.clear();
      await vault.putToken({ access, refresh: null, expiresAt: null });
      store.setState({ connected: true, needsReconnect: false, lastError: null });
      store.record(actor, "connectToken", {});
    },
    async disconnect(actor: string) {
      pending.clear();
      await vault.removeToken();
      store.setState({ connected: false, needsReconnect: false });
      store.record(actor, "disconnect", {});
    },
    /** A token valid for ten more minutes at least; `force` after ZenMoney refused the current one. */
    async accessToken(force = false) {
      const current = await vault.token();
      if (!current) {
        store.setState({ connected: false });
        throw new ZenmoneyStateError("ZenMoney не подключён.");
      }
      if (!force && (current.expiresAt === null || current.expiresAt - now() > refreshAheadMs)) return current.access;
      return (await refresh(current)).access;
    },
  };
}

export type ZenmoneyConnection = ReturnType<typeof createZenmoneyConnection>;
