import { expect, it, vi } from "vitest";
import { createGoogleAuth } from "./google-auth.ts";
import { createGoogleSignIn } from "./google-sign-in.ts";

it("completes a local callback and persists a verified synthetic credential", async () => {
  const rpc = vi.fn(async (_args: unknown) => ({ stored: true }));
  const google = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ access_token: "synthetic", refresh_token: "synthetic", scope: "https://www.googleapis.com/auth/calendar" }))).mockResolvedValueOnce(new Response(JSON.stringify({ email: "test@example.invalid", email_verified: true })));
  const signIn = createGoogleSignIn(createGoogleAuth(rpc as never, google as never), google as never);
  const started = await signIn.start({ accountId: "test@example.invalid", clientId: "client", clientSecret: "synthetic" });
  const authorization = new URL(started.url); const callback = new URL(authorization.searchParams.get("redirect_uri")!);
  callback.searchParams.set("state", authorization.searchParams.get("state")!); callback.searchParams.set("code", "synthetic");
  expect((await fetch(callback)).status).toBe(200);
  await vi.waitFor(() => expect(signIn.status(started.flowId)).toBe("done"));
  expect(rpc.mock.calls[0][0]).toMatchObject({ pluginId: "makosh-credential-vault", method: "experimental_put" });
});

it("closes pending callback listeners when the plugin stops", async () => {
  const signIn = createGoogleSignIn(createGoogleAuth(vi.fn() as never));
  const started = await signIn.start({ accountId: "test@example.invalid", clientId: "client", clientSecret: "synthetic" });
  const callback = new URL(new URL(started.url).searchParams.get("redirect_uri")!);
  await signIn.dispose();
  expect(signIn.status(started.flowId)).toBe("failed");
  await expect(fetch(callback)).rejects.toThrow();
});
