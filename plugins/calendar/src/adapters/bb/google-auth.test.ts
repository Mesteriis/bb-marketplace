import { describe, expect, it, vi } from "vitest";
import { createGoogleAuth, createAuthorizationRequest, createGoogleOAuthFlow } from "./google-auth.ts";

describe("Google Calendar authentication", () => {
  it("rejects an incorrect state before exchanging a code", async () => {
    const request = vi.fn();
    const auth = createGoogleAuth(vi.fn() as never, request as never);
    const flow = createGoogleOAuthFlow(auth, request as never);
    const start = flow.start({ accountId: "acct", clientId: "id", clientSecret: "synthetic", redirectUri: "http://127.0.0.1:1234" });
    await expect(flow.complete(start.flowId, "wrong-state", "code")).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  it("exchanges a code once and stores the refresh credential in Vault", async () => {
    const rpc = vi.fn(async (_args: unknown) => ({ stored: true }));
    const request = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ refresh_token: "synthetic-refresh", access_token: "synthetic-access", scope: "https://www.googleapis.com/auth/calendar" }), { status: 200 })).mockResolvedValueOnce(new Response(JSON.stringify({ email: "acct@example.invalid", email_verified: true }), { status: 200 }));
    const auth = createGoogleAuth(rpc as never, request as never);
    const flow = createGoogleOAuthFlow(auth, request as never);
    const started = flow.start({ accountId: "acct@example.invalid", clientId: "client", clientSecret: "synthetic", redirectUri: "http://127.0.0.1:1234/" });
    const state = new URL(started.url).searchParams.get("state")!;
    await expect(flow.complete(started.flowId, state, "synthetic-code")).resolves.toEqual({ accountId: "acct@example.invalid" });
    expect(rpc.mock.calls[0][0]).toMatchObject({ pluginId: "makosh-credential-vault", method: "experimental_put", input: { ref: "google:acct@example.invalid" } });
    await expect(flow.complete(started.flowId, state, "synthetic-code")).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(2);
  });
  it("creates a PKCE authorization request bound to state and account", () => {
    const flow = createAuthorizationRequest("account-1", "client-id", "http://127.0.0.1:1234", "state-value", "challenge-value");
    const url = new URL(flow.url);
    expect(url.searchParams.get("state")).toBe("state-value");
    expect(url.searchParams.get("code_challenge")).toBe("challenge-value");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(flow.accountId).toBe("account-1");
  });
  it("uses the requested Mail account and validates token scope", async () => {
    const rpc = vi.fn(async (_args: unknown) => ({ accessToken: "synthetic", expiresAt: "2030-01-01T00:00:00Z", scope: "https://www.googleapis.com/auth/calendar" }));
    const auth = createGoogleAuth(rpc as never);
    expect(await auth.mailToken("account-2", "google.calendar")).toEqual({ accessToken: "synthetic", expiresAt: 1893456000000 });
    expect(rpc.mock.calls[0][0]).toMatchObject({ pluginId: "makosh-mail", method: "plugin_google_token", input: { accountId: "account-2", right: "google.calendar" } });
  });
  it("refuses credentials bound to another account without sending a refresh request", async () => {
    const rpc = vi.fn(async () => ({ secret: JSON.stringify({ version: 1, accountId: "other", clientId: "id", clientSecret: "synthetic", refreshToken: "synthetic" }) }));
    const request = vi.fn();
    const auth = createGoogleAuth(rpc as never, request as never);
    await expect(auth.vaultToken("account-1")).rejects.toThrow("account mismatch");
    expect(request).not.toHaveBeenCalled();
  });
  it("never stores a refresh token for a different verified Google account", async () => {
    const rpc = vi.fn();
    const request = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "synthetic", refresh_token: "synthetic", scope: "https://www.googleapis.com/auth/calendar" }))).mockResolvedValueOnce(new Response(JSON.stringify({ email: "other@example.invalid", email_verified: true })));
    const auth = createGoogleAuth(rpc as never, request as never);
    const flow = createGoogleOAuthFlow(auth, request as never);
    const started = flow.start({ accountId: "expected@example.invalid", clientId: "client", clientSecret: "synthetic", redirectUri: "http://127.0.0.1:1234/" });
    await expect(flow.complete(started.flowId, new URL(started.url).searchParams.get("state")!, "synthetic")).rejects.toThrow("does not match");
    expect(rpc).not.toHaveBeenCalled();
  });
});
