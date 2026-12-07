import assert from "node:assert/strict";
import { test } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import plugin from "../server.ts";

/**
 * The whole server over a BB that records every call: settings, storage, hosts and the SDK answer nothing useful, and
 * the registered handlers are kept to be called as an agent would.
 */
function server() {
  const touched: string[] = [];
  let handlers: Record<string, (input: unknown, context: unknown) => unknown> = {};
  const tools: string[] = [];
  const services: string[] = [];
  const record = (path: string): unknown => new Proxy(function () {}, {
    get(_target, key) {
      if (key === "then") return undefined;
      if (typeof key === "symbol") return undefined;
      return record(path + "." + key);
    },
    apply(_target, _self, args) {
      touched.push(path);
      if (path === "bb.rpc.register") { handlers = args[1] as typeof handlers; return undefined; }
      if (path === "bb.agents.registerTool") tools.push((args[0] as {name: string}).name);
      if (path === "bb.background.service") services.push(args[0] as string);
      if (path.endsWith(".get") || path.endsWith(".list") || path.endsWith(".call")) return Promise.resolve(undefined);
      if (path.endsWith(".set") || path.endsWith(".delete") || path.endsWith(".experimental_set")) return Promise.resolve(undefined);
      return record(path + "()");
    },
  });
  const bb = record("bb") as BbPluginApi;
  plugin(bb);
  return {handlers, touched, tools, services};
}

test("an agent's call to check an account or to write settings is refused and reads or writes nothing", async () => {
  const {handlers, touched} = server();
  assert.equal(typeof handlers.accountCheck, "function");
  assert.equal(typeof handlers.settingsSet, "function");
  for (const kind of ["agent", "plugin", "cli"]) {
    touched.length = 0;
    const check = await handlers.accountCheck!({accountId: "acc-1", refresh: true}, {experimental_caller: {kind}}) as {ok: boolean; code?: string};
    const write = await handlers.settingsSet!({uiLanguage: "ru"}, {experimental_caller: {kind}}) as {ok: boolean; code?: string};
    assert.deepEqual([check.ok, check.code, write.ok, write.code], [false, "ACCESS_DENIED", false, "ACCESS_DENIED"], kind);
    assert.deepEqual(touched.filter(path => /storage|settings|hosts|sdk|fetch/.test(path)), [], kind);
  }
});

test("only Makosh TreadChat can read a thread diff through threadChanges; the old genui id is denied", async () => {
  const {handlers, touched} = server();
  for (const caller of [{kind:"client"}, {kind:"plugin",pluginId:"another"}, {kind:"plugin",pluginId:"genui"}]) {
    touched.length = 0;
    const result = await handlers.threadChanges!({threadId:"thr_test",target:{kind:"uncommitted"}}, {experimental_caller:caller}) as {code:string};
    assert.equal(result.code, "ACCESS_DENIED");
    assert.deepEqual(touched, []);
  }
});

test("an agent, a plugin or the CLI cannot turn the background server check on or change its interval, nor read its status; no agent tool touches it", async () => {
  const {handlers, touched, tools, services} = server();
  for (const kind of ["agent", "plugin", "cli"]) {
    for (const change of [{serverCheckEnabled: true}, {serverCheckMinutes: 5}, {serverCheckEnabled: false, serverCheckMinutes: 240}]) {
      touched.length = 0;
      const write = await handlers.settingsSet!(change, {experimental_caller: {kind}}) as {ok: boolean; code?: string};
      assert.deepEqual([write.ok, write.code], [false, "ACCESS_DENIED"], kind + JSON.stringify(change));
      assert.deepEqual(touched.filter(path => /storage|settings|hosts|sdk|fetch/.test(path)), [], kind);
    }
    touched.length = 0;
    const status = await handlers.serverCheckStatus!({}, {experimental_caller: {kind}}) as {ok: boolean; code?: string};
    assert.deepEqual([status.ok, status.code], [false, "ACCESS_DENIED"], kind);
    assert.deepEqual(touched.filter(path => /storage|hosts|sdk/.test(path)), [], kind);
  }
  assert.ok(services.includes("server-check-watch"));
  assert.equal(services.includes("fetch-watch"), false);
  assert.equal(typeof handlers.autoFetchRelease, "undefined");
  assert.deepEqual(tools.filter(name => /setting|server_?check|auto_?fetch|fetch_?watch/i.test(name)), []);
});
