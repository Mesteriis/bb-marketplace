import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import Database from "better-sqlite3";
import { expect, test, vi } from "vitest";
import activate from "../server.ts";
import * as credentials from "../src/adapters/bb/credentials.ts";
import * as tdjson from "../src/adapters/bb/tdjson.ts";
import { schemas } from "../src/core/contract.ts";

const invented = { chatId: -1009990001, title: "Вымышленный чат Альфа", text: "Вымышленное сообщение Бета" };

// Stands in for the Python helper: same pipes, invented Telegram answers.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const spawn = (command: string, args: string[], options: object) => {
    if (args.at(-1) !== "fixture") return actual.spawn(command, args, options);
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdin, stdout, kill: () => true });
    const send = (event: object) => stdout.write(`${JSON.stringify(event)}\n`);
    let buffered = "";
    let counting = false;
    stdin.on("data", (chunk: Buffer) => {
      buffered += chunk.toString();
      const lines = buffered.split("\n");
      buffered = lines.pop()!;
      for (const line of lines) {
        const query = JSON.parse(line) as Record<string, unknown>;
        if (query["@type"] === "makoshPerf") { counting = query.on === true; continue; }
        const extra = query["@extra"];
        const reply = (event: object) => send({ ...event, "@extra": extra });
        if (query["@type"] === "getAuthorizationState") reply({ "@type": "authorizationStateReady" });
        else if (query["@type"] === "getMe") reply({ "@type": "user", id: 7 });
        else if (query["@type"] === "getChat") reply({ "@type": "chat", id: invented.chatId, title: invented.title,
          type: { "@type": "chatTypeSupergroup", supergroup_id: 9990001 } });
        else if (query["@type"] === "getChatHistory") reply({ "@type": "messages", messages: [{ "@type": "message",
          chat_id: invented.chatId, id: 1048576, date: 1700000000, is_outgoing: true,
          content: { "@type": "messageText", text: { "@type": "formattedText", text: invented.text, entities: [] } } }] });
        else reply({ "@type": "error", code: 404, message: "Not in the fixture" });
        if (counting) send({ "@type": "makoshPerfStats", events: 1, loadsMs: 0.5, printMs: 0.25 });
      }
    });
    stdin.on("end", () => { stdout.end(); setImmediate(() => child.emit("close")); });
    return child;
  };
  return { ...actual, default: { ...actual, spawn }, spawn };
});

const cliContext = { threadId: "fixture", projectId: "fixture" };

test.runIf(process.platform === "darwin")("reports every stage after 100 chat switches without content or identifiers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bb-telegram-perf-host-"));
  const database = new Database(join(directory, "plugin.sqlite"));
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-telegram" });
  try {
    vi.spyOn(bb.storage, "database").mockReturnValue(database);
    vi.spyOn(tdjson, "findTdjsonLibrary").mockReturnValue("fixture");
    vi.spyOn(credentials, "readCredentials").mockReturnValue({ apiId: 1, apiHash: "fixture" });
    await activate(bb);
    await harness.behavior.setSettings({ sessionKey: Buffer.alloc(32, 7).toString("base64"), performanceCounters: true });
    await harness.behavior.callRpc("connect", null);
    const { connectionId } = await vi.waitFor(async () => {
      const auth = await harness.behavior.callRpc("status", null) as { state: string; connectionId: string };
      expect(auth.state).toBe("ready");
      return auth;
    });
    const call = (method: string, payload: unknown) =>
      harness.behavior.callRpc("sessionRpc", { connectionId, method, payload });
    for (let index = 0; index < 100; index++) {
      await call("history", { id: String(invented.chatId) });
      await expect(call("recordPerf", { switches: [{ commit: 20, frame: 12 }] })).resolves.toBe(true);
    }
    const output = await harness.behavior.runCli(["perf", "--json"], cliContext) as { exitCode: number; stdout: string };
    expect(output.exitCode).toBe(0);
    const report = JSON.parse(output.stdout) as { stages: Record<string, Record<string, number>>; python: Record<string, number> };
    for (const name of ["switch.commit", "switch.frame", "switch.total", "rpc.history"]) expect(report.stages[name]?.n).toBe(100);
    expect(report.stages["switch.commit"]).toEqual({ n: 100, median: 20, p95: 20, max: 20, sum: 2000 });
    expect(report.stages["switch.total"]).toEqual({ n: 100, median: 32, p95: 32, max: 32, sum: 3200 });
    expect(report.stages["tdlib.getChatHistory"]?.n).toBeGreaterThanOrEqual(100);
    expect(report.stages["bridge.node.parse"]?.n).toBeGreaterThanOrEqual(100);
    expect(report.stages["bridge.node.bytes"]?.n).toBeGreaterThanOrEqual(100);
    expect(report.python.events).toBeGreaterThanOrEqual(100);
    expect(report.stages["rpc.sessionRpc"]).toBeUndefined();
    expect(report.stages["rpc.recordPerf"]).toBeUndefined();
    for (const [name, summary] of Object.entries(report.stages)) {
      expect(name).toMatch(/^(switch\.(commit|frame|total)|bridge\.node\.(parse|bytes)|rpc\.[A-Za-z0-9]+|tdlib\.[A-Za-z]+)$/);
      if (name.startsWith("rpc.")) expect(Object.keys(schemas)).toContain(name.slice(4));
      expect(Object.keys(summary)).toEqual(["n", "median", "p95", "max", "sum"]);
      for (const value of Object.values(summary)) expect(typeof value).toBe("number");
    }
    const text = await harness.behavior.runCli(["perf"], cliContext) as { stdout: string };
    for (const printed of [output.stdout, text.stdout]) {
      for (const secret of ["Вымышлен", "1009990001", "9990001", "1048576"]) expect(printed).not.toContain(secret);
    }
    expect(text.stdout).toContain("switch.total  100  32  32  32  3200");

    await harness.behavior.runCli(["perf", "--reset"], cliContext);
    await harness.behavior.setSettings({ performanceCounters: false });
    await call("history", { id: String(invented.chatId) });
    await expect(call("recordPerf", { switches: [{ commit: 20, frame: 12 }] })).resolves.toBe(false);
    const off = await harness.behavior.runCli(["perf", "--json"], cliContext) as { stdout: string };
    expect(JSON.parse(off.stdout)).toEqual({ stages: {}, unanswered: {}, python: { events: 0, loadsMs: 0, printMs: 0 } });

    // One impossible sample must not cost the rest of its batch.
    await harness.behavior.setSettings({ performanceCounters: true });
    await expect(call("recordPerf", { switches: [{ commit: 5, frame: 900_000 }, { commit: 20, frame: 12 }] })).resolves.toBe(true);
    const after = await harness.behavior.runCli(["perf", "--json"], cliContext) as { stdout: string };
    expect(JSON.parse(after.stdout).stages["switch.total"]).toEqual({ n: 1, median: 32, p95: 32, max: 32, sum: 32 });
  } finally {
    await harness.lifecycle.dispose();
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
