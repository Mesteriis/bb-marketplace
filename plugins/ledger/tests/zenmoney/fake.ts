// A synthetic ZenMoney for tests and the browser stand: authorize (consent → redirect with a code), token (code and
// refresh grants), and /v8/diff/ answering what changed after the client's serverTimestamp. Every request is recorded.
// No real address, key or account: everything here is invented.

export const fakeApp = { key: "synthetic-consumer-key-7f3a", secret: "synthetic-consumer-secret-91c2" };

type Entity = Record<string, unknown> & { id: string | number };
type Stamped = { stamp: number; value: Entity };
export type FakeRequest = { path: string; method: string; headers: Record<string, string>; body: string };

export function createFakeZenmoney(options: { expiresIn?: number } = {}) {
  let clock = 1_796_000_000;
  const data = { instrument: new Map<string, Stamped>(), account: new Map<string, Stamped>(), tag: new Map<string, Stamped>(),
    transaction: new Map<string, Stamped>() };
  const deletions: { id: string; object: string; stamp: number; user: number }[] = [];
  const codes = new Map<string, { clientId: string; redirectUri: string }>();
  const access = new Map<string, { expiresAt: number }>();
  const refresh = new Set<string>();
  const issued: string[] = [];
  const requests: FakeRequest[] = [];
  const control = {
    /** The token endpoint refuses refresh grants (as after a password change). */
    refuseRefresh: false,
    /** Status forced on /v8/diff/ (e.g. 500), or a network failure. */
    diffStatus: null as number | null,
    diffNetworkDown: false,
    /** Extra bytes padded into the next diff answer. */
    pad: 0,
    expiresIn: options.expiresIn ?? 86_400,
    /** The OAuth code exchange answers with an access token only: no refresh token, no expiry (tails, money 3). */
    bareToken: false,
    /** Milliseconds the next diff waits before answering. */
    delayMs: 0,
  };
  let counter = 0;

  function put(kind: keyof typeof data, value: Entity) {
    clock += 1;
    data[kind].set(String(value.id), { stamp: clock, value: { changed: clock, ...value } });
  }
  function issue() {
    counter += 1;
    const token = { access: `synthetic-access-${counter}-c0ffee`, refresh: `synthetic-refresh-${counter}-beef` };
    access.set(token.access, { expiresAt: Date.now() + control.expiresIn * 1000 });
    refresh.add(token.refresh);
    issued.push(token.access, token.refresh);
    if (control.bareToken) return { access_token: token.access, token_type: "bearer" };
    return { access_token: token.access, token_type: "bearer", expires_in: control.expiresIn, refresh_token: token.refresh };
  }
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
    status, headers: { "content-type": "application/json" } });

  async function handle(url: URL, init: RequestInit): Promise<Response> {
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const body = typeof init.body === "string" ? init.body : "";
    requests.push({ path: url.pathname, method: init.method ?? "GET", headers, body });
    if (init.redirect !== "error") throw new Error("Перенаправления к ZenMoney должны быть запрещены.");
    if (url.pathname === "/oauth2/token/" && init.method === "POST") {
      if (headers["content-type"] !== "application/x-www-form-urlencoded") return json({ error: "invalid_request" }, 400);
      const form = new URLSearchParams(body);
      if (form.get("client_id") !== fakeApp.key || form.get("client_secret") !== fakeApp.secret) return json({ error: "invalid_client" }, 401);
      if (form.get("grant_type") === "authorization_code") {
        const known = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        if (!known || known.redirectUri !== form.get("redirect_uri")) return json({ error: "invalid_grant" }, 400);
        return json(issue());
      }
      if (form.get("grant_type") === "refresh_token") {
        const token = form.get("refresh_token") ?? "";
        if (control.refuseRefresh || !refresh.has(token)) return json({ error: "invalid_grant" }, 400);
        refresh.delete(token);
        return json(issue());
      }
      return json({ error: "unsupported_grant_type" }, 400);
    }
    if (url.pathname === "/v8/diff/" && init.method === "POST") {
      if (control.diffNetworkDown) throw new TypeError("fetch failed");
      if (control.delayMs) await new Promise(resolve => setTimeout(resolve, control.delayMs));
      if (control.diffStatus) return json({ error: "synthetic" }, control.diffStatus);
      const bearer = /^Bearer (.+)$/u.exec(headers.authorization ?? "")?.[1] ?? "";
      const token = access.get(bearer);
      if (!token || token.expiresAt <= Date.now()) return json({ error: "unauthorized" }, 401);
      const request = JSON.parse(body) as { serverTimestamp: number };
      const since = request.serverTimestamp;
      const changed = (kind: keyof typeof data) => [...data[kind].values()].filter(row => row.stamp > since).map(row => row.value);
      const answer: Record<string, unknown> = {
        serverTimestamp: clock, instrument: changed("instrument"), account: changed("account"), tag: changed("tag"),
        transaction: changed("transaction"), merchant: [], user: [{ id: 1, currency: 2 }],
        deletion: deletions.filter(row => row.stamp > since),
      };
      if (control.pad) answer.padding = "x".repeat(control.pad);
      return json(answer);
    }
    return json({ error: "not_found" }, 404);
  }

  return {
    control, requests, issued,
    /** The consent page: the owner allows access and ZenMoney redirects to `redirect_uri` with a code and the state. */
    authorize(address: string) {
      const url = new URL(address);
      if (url.origin !== "https://api.zenmoney.ru" || url.pathname !== "/oauth2/authorize/" || url.searchParams.get("response_type") !== "code"
        || url.searchParams.get("client_id") !== fakeApp.key) throw new Error("Неверный адрес authorize.");
      counter += 1;
      const code = `synthetic-code-${counter}`;
      const redirectUri = url.searchParams.get("redirect_uri") ?? "";
      codes.set(code, { clientId: fakeApp.key, redirectUri });
      const back = new URL(redirectUri);
      back.searchParams.set("code", code);
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      return back;
    },
    /** A ready personal access token without expiry or refresh (as the owner copies it from ZenMoney's site). */
    personalToken() {
      counter += 1;
      const value = `synthetic-personal-${counter}-d00d`;
      access.set(value, { expiresAt: Number.POSITIVE_INFINITY });
      issued.push(value);
      return value;
    },
    /** Makes every issued access token expired, so the next diff answers 401. */
    expireAccess() {
      for (const token of access.values()) token.expiresAt = 0;
    },
    instrument: (value: { id: number; shortTitle: string }) => put("instrument", { title: value.shortTitle, symbol: "¤", rate: 1, ...value }),
    account: (value: Entity) => put("account", { user: 1, inBalance: true, enableCorrection: false, enableSMS: false, archive: false,
      syncID: null, balance: 0, ...value }),
    tag: (value: Entity) => put("tag", { user: 1, parent: null, showIncome: true, showOutcome: true, ...value }),
    transaction: (value: Entity) => put("transaction", { created: clock, user: 1, deleted: false, hold: null, tag: null, merchant: null,
      payee: null, originalPayee: null, comment: null, opIncome: null, opIncomeInstrument: null, opOutcome: null, opOutcomeInstrument: null,
      ...value }),
    change(kind: keyof typeof data, id: string, patch: Record<string, unknown>) {
      const current = data[kind].get(id);
      if (!current) throw new Error(`Нет ${kind} ${id}`);
      put(kind, { ...current.value, ...patch, id: current.value.id });
    },
    remove(object: string, id: string) {
      clock += 1;
      deletions.push({ id, object, stamp: clock, user: 1 });
    },
    /** A fetch for `https://api.zenmoney.ru`; other addresses go to `fallback` (none in tests). */
    fetch(fallback?: typeof fetch) {
      return (input: string | URL | Request, init: RequestInit = {}) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin === "https://api.zenmoney.ru") return handle(url, init);
        if (fallback) return fallback(input, init);
        return Promise.reject(new TypeError("fetch failed"));
      };
    },
  };
}

export type FakeZenmoney = ReturnType<typeof createFakeZenmoney>;

/** Accounts, tags and operations of a synthetic owner: BBVA EUR card, Revolut EUR and USD, a Т-Банк rouble card, cash. */
export function seedFakeZenmoney(zm: FakeZenmoney) {
  zm.instrument({ id: 3, shortTitle: "EUR" });
  zm.instrument({ id: 2, shortTitle: "RUB" });
  zm.instrument({ id: 1, shortTitle: "USD" });
  zm.account({ id: "zm-bbva", title: "BBVA Visa", type: "ccard", instrument: 3, syncID: ["1332"], balance: 1834.25 });
  zm.account({ id: "zm-rev-eur", title: "Revolut EUR", type: "checking", instrument: 3, balance: 80 });
  zm.account({ id: "zm-rev-usd", title: "Revolut USD", type: "checking", instrument: 1, balance: 21.5 });
  zm.account({ id: "zm-tb", title: "Т-Банк Black", type: "ccard", instrument: 2, syncID: ["4321"], balance: -1200.5 });
  zm.account({ id: "zm-cash", title: "Кошелёк", type: "cash", instrument: 3, balance: 40 });
  zm.tag({ id: "tag-food", title: "продукты" });
  zm.tag({ id: "tag-cafe", title: "Кафе и рестораны" });
  zm.tag({ id: "tag-fun", title: "Хобби" });
}

export const tx = (id: string) => `00000000-0000-4000-8000-${id.padStart(12, "0")}`;
