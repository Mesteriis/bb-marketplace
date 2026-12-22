import { describe, expect, it } from "vitest";
import { McpOAuthProvider, type OAuthCredentialRecord, type OAuthCredentialStore } from "./oauth.js";

class MemorySecrets implements OAuthCredentialStore {
  readonly records = new Map<string, OAuthCredentialRecord>();
  async get(key: string) { return this.records.get(key); }
  async set(key: string, value: OAuthCredentialRecord) { this.records.set(key, value); }
  async delete(key: string) { this.records.delete(key); }
}

describe("McpOAuthProvider", () => {
  it("persists PKCE state and credentials without exposing them in status", async () => {
    const secrets = new MemorySecrets();
    const provider = new McpOAuthProvider(
      "plugin:server",
      new URL("https://mcp.example.test/mcp"),
      new URL("http://127.0.0.1:4000/callback?pluginId=plugin&serverId=server"),
      secrets,
    );
    expect(provider.clientMetadata).toEqual(expect.objectContaining({
      client_name: "BB Agent Plugins",
      token_endpoint_auth_method: "none",
      redirect_uris: ["http://127.0.0.1:4000/callback?pluginId=plugin&serverId=server"],
    }));
    expect(await provider.status()).toBe("unauthenticated");

    const state = await provider.state();
    await expect(provider.validateState("wrong")).rejects.toThrow("state mismatch");
    await expect(provider.validateState(state)).resolves.toBeUndefined();
    await provider.saveCodeVerifier("verifier");
    await provider.redirectToAuthorization(new URL("https://auth.example.test/authorize?state=" + state));
    expect(await provider.status()).toBe("authorizing");
    expect(provider.getAuthorizationUrl()).toContain("auth.example.test");
    const reloadedProvider = new McpOAuthProvider(
      "plugin:server",
      new URL("https://mcp.example.test/mcp"),
      new URL("http://127.0.0.1:4000/callback?pluginId=plugin&serverId=server"),
      secrets,
    );
    expect(await reloadedProvider.authorizationUrlValue()).toContain("auth.example.test");

    await provider.saveTokens({ access_token: "secret-access-token", token_type: "Bearer", refresh_token: "secret-refresh-token" });
    await provider.clearPending();
    expect(await provider.status()).toBe("authenticated");
    expect(await provider.tokens()).toEqual(expect.objectContaining({ access_token: "secret-access-token" }));

    await provider.invalidateCredentials("tokens");
    expect(await provider.status()).toBe("unauthenticated");
    expect(secrets.records.get("plugin:server")?.codeVerifier).toBeUndefined();
  });

  it("drops a registered client whose redirect URIs no longer include the current callback", async () => {
    const secrets = new MemorySecrets();
    const server = new URL("https://mcp.example.test/mcp");
    const registered = { client_id: "dyn_1", redirect_uris: ["http://127.0.0.1:4000/callback?pluginId=plugin&serverId=server"] };
    secrets.records.set("plugin:server", { clientInformation: registered });

    const same = new McpOAuthProvider("plugin:server", server, new URL(registered.redirect_uris[0]!), secrets);
    expect(await same.clientInformation()).toEqual(registered);

    const moved = new McpOAuthProvider("plugin:server", server, new URL("http://localhost:4000/callback?pluginId=plugin&serverId=server"), secrets);
    expect(await moved.clientInformation()).toBeUndefined();
  });

  it("forgets a pending authorization URL built for another callback", async () => {
    const secrets = new MemorySecrets();
    const server = new URL("https://mcp.example.test/mcp");
    const oldCallback = "http://127.0.0.1:4000/callback?pluginId=plugin&serverId=server";
    const newCallback = "http://localhost:4000/callback?pluginId=plugin&serverId=server";
    const pendingUrl = "https://auth.example.test/authorize?client_id=dyn_1&redirect_uri=" + encodeURIComponent(oldCallback);
    secrets.records.set("plugin:server", {
      state: "nonce", codeVerifier: "verifier", authorizationUrl: pendingUrl,
      clientInformation: { client_id: "dyn_1", redirect_uris: [oldCallback] },
    });

    const same = new McpOAuthProvider("plugin:server", server, new URL(oldCallback), secrets);
    expect(await same.authorizationUrlValue()).toBe(pendingUrl);
    expect(await same.status()).toBe("authorizing");

    const moved = new McpOAuthProvider("plugin:server", server, new URL(newCallback), secrets);
    expect(await moved.authorizationUrlValue()).toBeUndefined();
    expect(await moved.status()).toBe("unauthenticated");
    expect(secrets.records.get("plugin:server")?.state).toBeUndefined();
    expect(secrets.records.get("plugin:server")?.codeVerifier).toBeUndefined();
  });

  it("forgets a pending authorization URL that names a client it no longer uses", async () => {
    const server = new URL("https://mcp.example.test/mcp");
    const callback = "http://localhost:4000/callback?pluginId=plugin&serverId=server";
    const pendingUrl = "https://auth.example.test/authorize?client_id=dyn_1&redirect_uri=" + encodeURIComponent(callback);
    const pending = { state: "nonce", codeVerifier: "verifier", authorizationUrl: pendingUrl };

    // Registered for the old callback: the link is built from a rejected client.
    const stale = new MemorySecrets();
    stale.records.set("plugin:server", { ...pending, clientInformation: { client_id: "dyn_1", redirect_uris: ["http://127.0.0.1:4000/callback?pluginId=plugin&serverId=server"] } });
    const staleProvider = new McpOAuthProvider("plugin:server", server, new URL(callback), stale);
    expect(await staleProvider.authorizationUrlValue()).toBeUndefined();
    expect(await staleProvider.status()).toBe("unauthenticated");
    expect(stale.records.get("plugin:server")?.state).toBeUndefined();

    // A registration saved without redirect URIs and by an older version: unknown callback, register again.
    const legacy = new MemorySecrets();
    legacy.records.set("plugin:server", { ...pending, clientInformation: { client_id: "dyn_1" } });
    const legacyProvider = new McpOAuthProvider("plugin:server", server, new URL(callback), legacy);
    expect(await legacyProvider.clientInformation()).toBeUndefined();
    expect(await legacyProvider.authorizationUrlValue()).toBeUndefined();

    // Registered by this version for this callback: the link stays.
    const current = new MemorySecrets();
    const currentProvider = new McpOAuthProvider("plugin:server", server, new URL(callback), current);
    await currentProvider.saveClientInformation({ client_id: "dyn_1" });
    current.records.set("plugin:server", { ...current.records.get("plugin:server"), ...pending });
    expect(await currentProvider.clientInformation()).toEqual({ client_id: "dyn_1" });
    expect(await currentProvider.authorizationUrlValue()).toBe(pendingUrl);
  });

  it("keeps the registered client while its tokens are in use", async () => {
    const secrets = new MemorySecrets();
    const client = { client_id: "dyn_1", redirect_uris: ["http://127.0.0.1:4000/callback?pluginId=plugin&serverId=server"] };
    secrets.records.set("plugin:server", { clientInformation: client, tokens: { access_token: "a", token_type: "Bearer", refresh_token: "r" } });
    const provider = new McpOAuthProvider("plugin:server", new URL("https://mcp.example.test/mcp"), new URL("http://localhost:4000/callback?pluginId=plugin&serverId=server"), secrets);
    expect(await provider.clientInformation()).toEqual(client);
  });
});
