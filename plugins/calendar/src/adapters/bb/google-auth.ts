import { z } from "zod";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

type CallRpc = <T>(args: { pluginId: string; method: string; input: unknown; outputSchema: z.ZodType<T> }) => Promise<T>;
const tokenSchema = z.object({ accessToken: z.string().min(1), expiresAt: z.string(), scope: z.string() });
const secretSchema = z.object({ secret: z.string().nullable() });
const credentialSchema = z.object({ version: z.literal(1), accountId: z.string().min(1), clientId: z.string().min(1), clientSecret: z.string().min(1), refreshToken: z.string().min(1) });
export type GoogleCredential = z.infer<typeof credentialSchema>;

export function createAuthorizationRequest(accountId: string, clientId: string, redirectUri: string, state: string, challenge: string) {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: "code", scope: "openid email https://www.googleapis.com/auth/calendar", access_type: "offline", prompt: "consent", state, code_challenge: challenge, code_challenge_method: "S256" }).toString();
  return { accountId, url: url.toString() };
}

export function createGoogleAuth(callRpc: CallRpc, request: typeof fetch = fetch) {
  return {
    async checkMailGrant(accountId: string) {
      const info = await callRpc({ pluginId: "makosh-mail", method: "plugin_access_info", input: {}, outputSchema: z.object({ grants: z.array(z.object({ right: z.string(), accountId: z.string() })) }) });
      return info.grants.some((grant) => grant.accountId === accountId && grant.right === "google.calendar");
    },
    async mailToken(accountId: string, right: "google.calendar") {
      const token = await callRpc({ pluginId: "makosh-mail", method: "plugin_google_token", input: { accountId, right }, outputSchema: tokenSchema });
      const expiresAt = Date.parse(token.expiresAt);
      if (!Number.isFinite(expiresAt) || !token.scope.split(/\s+/).includes("https://www.googleapis.com/auth/calendar")) throw new Error("Mail returned an invalid Google Calendar token");
      return { accessToken: token.accessToken, expiresAt };
    },
    async saveCredential(credential: GoogleCredential) {
      const validated = credentialSchema.parse(credential);
      await callRpc({ pluginId: "makosh-credential-vault", method: "experimental_put", input: { ref: `google:${validated.accountId}`, secret: JSON.stringify(validated) }, outputSchema: z.object({ stored: z.literal(true) }) });
    },
    async vaultToken(accountId: string) {
      const { secret } = await callRpc({ pluginId: "makosh-credential-vault", method: "experimental_get", input: { ref: `google:${accountId}` }, outputSchema: secretSchema });
      if (secret === null) return null;
      const credential = credentialSchema.parse(JSON.parse(secret));
      if (credential.accountId !== accountId) throw new Error("Google credential account mismatch");
      const body = new URLSearchParams({ client_id: credential.clientId, client_secret: credential.clientSecret, refresh_token: credential.refreshToken, grant_type: "refresh_token" });
      const response = await request("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
      if (!response.ok) throw new Error(`Google token refresh failed (${response.status})`);
      const token = z.object({ access_token: z.string().min(1), expires_in: z.number().positive() }).parse(await response.json());
      return { accessToken: token.access_token, expiresAt: Date.now() + token.expires_in * 1000 };
    },
  };
}

export function createGoogleOAuthFlow(auth: ReturnType<typeof createGoogleAuth>, request: typeof fetch = fetch) {
  type Flow = { accountId: string; clientId: string; clientSecret: string; redirectUri: string; state: string; verifier: string; expiresAt: number };
  const flows = new Map<string, Flow>();
  return {
    start(input: { accountId: string; clientId: string; clientSecret: string; redirectUri: string }) {
      const redirect = new URL(input.redirectUri);
      if (redirect.protocol !== "http:" || redirect.hostname !== "127.0.0.1" || !redirect.port || redirect.pathname !== "/" || redirect.search || redirect.hash) throw new Error("Invalid OAuth redirect");
      if (!input.accountId || !input.clientId || !input.clientSecret) throw new Error("Missing Google account or client");
      const verifier = randomBytes(32).toString("base64url");
      const state = randomBytes(32).toString("base64url");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const flowId = randomUUID();
      for (const [id, flow] of flows) if (flow.expiresAt <= Date.now()) flows.delete(id);
      flows.set(flowId, { ...input, verifier, state, expiresAt: Date.now() + 600_000 });
      return { flowId, url: createAuthorizationRequest(input.accountId, input.clientId, input.redirectUri, state, challenge).url };
    },
    async complete(flowId: string, state: string, code: string, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const flow = flows.get(flowId);
      if (!flow || flow.expiresAt <= Date.now()) { flows.delete(flowId); throw new Error("OAuth flow expired"); }
      const actual = Buffer.from(state); const expected = Buffer.from(flow.state);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error("Invalid OAuth state");
      flows.delete(flowId);
      if (!code) throw new Error("OAuth authorization denied");
      const body = new URLSearchParams({ client_id: flow.clientId, client_secret: flow.clientSecret, redirect_uri: flow.redirectUri, code, code_verifier: flow.verifier, grant_type: "authorization_code" });
      const response = await request("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, signal });
      if (!response.ok) throw new Error(`Google authorization failed (${response.status})`);
      const token = z.object({ refresh_token: z.string().min(1), access_token: z.string().min(1), scope: z.string() }).parse(await response.json());
      if (!token.scope.split(/\s+/).includes("https://www.googleapis.com/auth/calendar")) throw new Error("Google Calendar scope not granted");
      signal?.throwIfAborted();
      const identityResponse = await request("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${token.access_token}` }, signal });
      if (!identityResponse.ok) throw new Error("Cannot verify Google account");
      const identity = z.object({ email: z.string().email(), email_verified: z.literal(true) }).parse(await identityResponse.json());
      if (identity.email.toLowerCase() !== flow.accountId.toLowerCase()) throw new Error("Google account does not match the selected account");
      signal?.throwIfAborted();
      await auth.saveCredential({ version: 1, accountId: flow.accountId, clientId: flow.clientId, clientSecret: flow.clientSecret, refreshToken: token.refresh_token });
      return { accountId: flow.accountId };
    },
    dispose() { flows.clear(); },
  };
}
