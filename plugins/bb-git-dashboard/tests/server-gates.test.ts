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

test("only GenUI can read a thread diff through threadChanges", async () => {
  const {handlers, touched} = server();
  for (const caller of [{kind:"client"}, {kind:"plugin",pluginId:"another"}]) {
    touched.length = 0;
    const result = await handlers.threadChanges!({threadId:"thr_test",target:{kind:"uncommitted"}}, {experimental_caller:caller}) as {code:string};
    assert.equal(result.code, "ACCESS_DENIED");
    assert.deepEqual(touched, []);
  }
});

test("an agent, a plugin or the CLI cannot turn the background fetch on or change its interval, nor read its status; no agent tool touches it", async () => {
  const {handlers, touched, tools, services} = server();
  for (const kind of ["agent", "plugin", "cli"]) {
    for (const change of [{autoFetchEnabled: true}, {autoFetchMinutes: 5}, {autoFetchEnabled: false, autoFetchMinutes: 240}]) {
      touched.length = 0;
      const write = await handlers.settingsSet!(change, {experimental_caller: {kind}}) as {ok: boolean; code?: string};
      assert.deepEqual([write.ok, write.code], [false, "ACCESS_DENIED"], kind + JSON.stringify(change));
      assert.deepEqual(touched.filter(path => /storage|settings|hosts|sdk|fetch/.test(path)), [], kind);
    }
    const status = await handlers.autoFetchStatus!({}, {experimental_caller: {kind}}) as {ok: boolean; code?: string};
    assert.deepEqual([status.ok, status.code], [false, "ACCESS_DENIED"], kind);
  }
  assert.ok(services.includes("fetch-watch"));
  assert.deepEqual(tools.filter(name => /setting|fetch_?watch|auto_?fetch/i.test(name)), []);
});

test("only the app can return a copy to the background fetch or read the list of skipped copies", async () => {
  const {handlers, touched} = server();
  for (const kind of ["agent", "plugin", "cli"]) {
    touched.length = 0;
    const release = await handlers.autoFetchRelease!({copyId: "x"}, {experimental_caller: {kind}}) as {ok: boolean; code?: string};
    const all = await handlers.autoFetchRelease!({}, {experimental_caller: {kind}}) as {ok: boolean; code?: string};
    const status = await handlers.autoFetchStatus!({}, {experimental_caller: {kind}}) as {ok: boolean; code?: string};
    assert.deepEqual([release.ok, release.code, all.ok, all.code, status.ok, status.code], [false, "ACCESS_DENIED", false, "ACCESS_DENIED", false, "ACCESS_DENIED"], kind);
    assert.deepEqual(touched.filter(path => /storage|hosts|sdk/.test(path)), [], kind);
  }
});
