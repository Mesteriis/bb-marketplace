import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import Database from "better-sqlite3";
import { afterEach, describe, expect, test, vi } from "vitest";
import activate from "../server.ts";
import * as credentials from "../src/adapters/bb/credentials.ts";
import * as tdjson from "../src/adapters/bb/tdjson.ts";
import * as telegram from "../src/adapters/bb/telegram.ts";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanups.splice(0).reverse()) await run();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const signInScreen = { "@type": "authorizationStateWaitOtherDeviceConfirmation", link: "tg://login?token=fixture" };

// The server alone, with a saved session and a TDLib that answers as the scenario says.
async function start(answer: "broken" | "signed-out" | "silent") {
  const directory = await mkdtemp(join(tmpdir(), "telegram-autostart-"));
  const database = new Database(join(directory, "plugin.sqlite"));
  await mkdir(join(directory, "tdlib"));
  await writeFile(join(directory, "tdlib", "td.binlog"), "fixture");
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-telegram",
    settings: { sessionKey: Buffer.alloc(32, 7).toString("base64") } });
  vi.spyOn(bb.storage, "database").mockReturnValue(database);
  vi.spyOn(tdjson, "findTdjsonLibrary").mockReturnValue("fixture");
  vi.spyOn(credentials, "readCredentials").mockReturnValue({ apiId: 1, apiHash: "fixture" });
  const sessions: { closed: boolean; update: (event: tdjson.TdObject) => void }[] = [];
  const actual = telegram.createTelegram;
  vi.spyOn(telegram, "createTelegram").mockImplementation((options, _, ...listeners) =>
    actual(options, (_library, update) => {
      const session = { closed: false, update };
      sessions.push(session);
      return { close: async () => { session.closed = true; }, request: async (query) => {
        if (query["@type"] !== "getAuthorizationState") throw new tdjson.TdError(400);
        if (answer === "broken") throw new tdjson.TdError(400);
        if (answer === "signed-out") return signInScreen;
        return new Promise<tdjson.TdObject>(() => {});
      } };
    }, ...listeners));
  vi.useFakeTimers();
  await activate(bb);
  let disposed = false;
  const dispose = async () => { if (!disposed) { disposed = true; await harness.lifecycle.dispose(); } };
  cleanups.push(async () => { await dispose(); database.close(); await rm(directory, { recursive: true, force: true }); });
  const state = async () => (await harness.behavior.callRpc("status", null) as { state: string }).state;
  return { harness, sessions, dispose, state, pass: (milliseconds: number) => vi.advanceTimersByTimeAsync(milliseconds) };
}

describe.runIf(process.platform === "darwin")("connecting a saved session by itself", () => {
  test("retries a failing start after 2, 5 and 10 seconds and then gives up", async () => {
    const host = await start("broken");
    const counts: number[] = [];
    let elapsed = 0;
    for (const at of [1_900, 2_600, 6_600, 8_500, 16_500, 18_000, 120_000]) {
      await host.pass(at - elapsed);
      elapsed = at;
      counts.push(host.sessions.length);
    }
    expect(counts).toEqual([1, 2, 2, 3, 3, 4, 4]);
    expect(host.sessions.map(({ closed }) => closed)).toEqual([true, true, true, true]);
    expect(await host.state()).toBe("idle");
  });

  test("does not retry a signed-out account", async () => {
    const host = await start("signed-out");
    await host.pass(60_000);
    expect(host.sessions.map(({ closed }) => closed)).toEqual([true]);
    expect(await host.state()).toBe("idle");
  });

  test("still closes a sign-in screen that appears long after the start", async () => {
    const host = await start("silent");
    await host.pass(300_000);
    expect(host.sessions.map(({ closed }) => closed)).toEqual([false]);
    host.sessions[0]!.update({ "@type": "updateAuthorizationState", authorization_state: signInScreen });
    await host.pass(5_100);
    expect(host.sessions.map(({ closed }) => closed)).toEqual([true]);
  });

  test("leaves the sign-in screen to a document that asked to connect", async () => {
    const host = await start("silent");
    await host.pass(1_000);
    await host.harness.behavior.callRpc("connect", null);
    host.sessions[0]!.update({ "@type": "updateAuthorizationState", authorization_state: signInScreen });
    await host.pass(60_000);
    expect(host.sessions.map(({ closed }) => closed)).toEqual([false]);
  });

  test("stops when the plugin is disposed", async () => {
    const host = await start("broken");
    await host.pass(1_000);
    await host.dispose();
    await host.pass(60_000);
    expect(host.sessions).toHaveLength(1);
  });
});
