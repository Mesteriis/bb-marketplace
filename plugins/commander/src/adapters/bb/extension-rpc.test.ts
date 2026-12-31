import { expect, test } from "vitest";
import { extensionFixture } from "./testing/extension-package.ts";

test("all eleven management methods refuse an agent before accessing the store", async () => {
  const { db, data, host } = extensionFixture();
  const { createExtensionStore } = await import("./extension-store.ts");
  const { createExtensionRpc } = await import("./extension-rpc.ts");
  const handlers = createExtensionRpc(createExtensionStore({ db, dataDir: data, host }), host);
  expect(Object.keys(handlers)).toEqual([
    "extension_list", "extension_inspect", "extension_install", "extension_enable", "extension_disable",
    "extension_remove", "extension_update", "extension_rollback", "extension_confirm_modified", "extension_journal",
    "extension_retry_recovery",
  ]);
  for (const handler of Object.values(handlers)) {
    await expect(handler({} as never, { kind: "agent", threadId: "thread-a" }, new AbortController().signal))
      .rejects.toMatchObject({ code: "forbidden" });
  }
});

test("the real server uses the selected toolchain and disposes the extension process group", async () => {
  const { default: Database } = await import("better-sqlite3");
  const { default: activate } = await import("../../../server.ts");
  const runtime = await import("./extension-host.ts");
  const { mkdtempSync, copyFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { writePackage } = await import("./testing/extension-package.ts");
  const { onTestFinished, vi } = await import("vitest");
  const sourceRoot = mkdtempSync(join(tmpdir(), "commander-s36-dispose-"));
  const db = new Database(join(sourceRoot, "data.db"));
  const shutdown: (() => Promise<void>)[] = [];
  let handlers: Record<string, (input: unknown, ctx: unknown) => Promise<unknown>> = {};
  const bb = {
    storage: {
      database: () => db,
      migrate: (_db: unknown, statements: string[]) => db.exec(statements.join("\n")),
      kv: {},
    },
    rpc: { register: (_contract: unknown, methods: typeof handlers) => { handlers = methods; } },
    hosts: { experimental_client: () => ({}) }, realtime: { publish() {} }, log: { error() {}, warn() {} },

    agents: { configure() {}, registerTool() {} }, cli: { register() {} }, background: { service() {} },
    onDispose: (hook: () => Promise<void>) => shutdown.push(hook),
  } as unknown as import("@get-bb/plugin-sdk").BbPluginApi;
  const signal = new AbortController().signal;
  const rpc = (method: string, input: unknown, kind = "client") => handlers[method](input, {
    experimental_caller: { kind }, experimental_signal: signal,
  });
  const capture = vi.spyOn(runtime, "createExtensionHost");
  onTestFinished(async () => {
    try { await capture.mock.results[0]?.value?.shutdown(); }
    finally {
      capture.mockRestore();
      db.close();
      rmSync(sourceRoot, { recursive: true, force: true });
    }
  });
  const toolchain = () => runtime.resolveExtensionToolchain({
    environment: () => ({ PATH: "/commander-s36-toolchain" }),
    node: () => process.execPath,
  });
  const source = writePackage(join(sourceRoot, "package"));
  copyFileSync("tests/fixtures/extensions/hang-tree.mjs", join(source.path, "s36-echo.mjs"));
  copyFileSync("tests/fixtures/extensions/group-grandchild.mjs", join(source.path, "group-grandchild.mjs"));

  activate(bb, toolchain);
  expect(capture).toHaveBeenCalledWith(expect.objectContaining({ path: "/commander-s36-toolchain", nodePath: process.execPath }));
  const host: import("./extension-host.ts").ExtensionHost = capture.mock.results[0].value;
  const { extensionRpcSchemas } = await import("../../core/wire/rpc.ts");
  const inspected = extensionRpcSchemas.extension_inspect.output.parse(await rpc("extension_inspect", { source }));
  if (inspected.status !== "ready") throw new Error("Expected ready stage");
  const installed = await rpc("extension_install", { token: inspected.token }) as import("./extension-host.ts").ExtensionRef;
  await expect(rpc("extension_enable", { id: "owner.echo" }, "agent")).rejects.toMatchObject({ code: "forbidden" });
  await rpc("extension_enable", { id: "owner.echo" });
  const pending = host.call(installed, "viewer.close", { docId: "doc" }, new AbortController().signal).catch((error: unknown) => error);
  let grandchild = 0;
  await vi.waitFor(() => {
    const line = host.journal("owner.echo").find((entry) => entry.source === "stderr");
    expect(line?.text).toMatch(/^grandchild \d+\n$/);
    grandchild = Number(line?.text.trim().split(" ")[1]);
  });
  for (const hook of shutdown) await hook();
  expect(host.state("owner.echo", "1.0.0")).toBe("stopped");
  expect(await pending).toMatchObject({ code: "cancelled" });
  if (process.platform !== "win32") {
    await vi.waitFor(() => expect(() => process.kill(grandchild, 0)).toThrow(/ESRCH/));
  }
});

test("extension_journal returns both stdout and stderr lines through the owner RPC and the contract", async () => {
  const { join } = await import("node:path");
  const { writeFileSync } = await import("node:fs");
  const { vi } = await import("vitest");
  const { extensionRpcSchemas } = await import("../../core/wire/rpc.ts");
  const { root, db, data, host } = extensionFixture();
  const { createExtensionStore } = await import("./extension-store.ts");
  const { createExtensionRpc } = await import("./extension-rpc.ts");
  const { writePackage } = await import("./testing/extension-package.ts");
  const store = createExtensionStore({ db, dataDir: data, host });
  const handlers = createExtensionRpc(store, host);
  const owner = { kind: "owner" } as const;
  const signal = new AbortController().signal;
  const source = writePackage(join(root, "package"));
  writeFileSync(join(source.path, "s36-echo.mjs"), [
    'import { peer } from "./peer.mjs";',
    'process.stdout.write("journal-out\\n");',
    'process.stderr.write("journal-err\\n");',
    "peer({ onRequest({ id }, reply) { reply(id); } });",
    "",
  ].join("\n"));
  const inspected = await handlers.extension_inspect({ source }, owner, signal);
  if (inspected.status !== "ready") throw new Error("Expected ready stage");
  await handlers.extension_install({ token: inspected.token }, owner, signal);
  await handlers.extension_enable({ id: "owner.echo" } as never, owner, signal);
  const installed = store.active("owner.echo");
  if (!installed) throw new Error("Extension is not active");
  await host.call(installed, "viewer.close", { docId: "doc" }, signal);
  await vi.waitFor(async () => {
    const journal = extensionRpcSchemas.extension_journal.output.parse(
      await handlers.extension_journal({ id: "owner.echo" } as never, owner, signal),
    );
    expect(journal.lines.filter((line) => line.source !== "host")).toEqual(expect.arrayContaining([
      { version: "1.0.0", source: "stdout", text: "journal-out\n" },
      { version: "1.0.0", source: "stderr", text: "journal-err\n" },
    ]));
  });
});

test("inspect and token update pass through the owner contracts", async () => {
  const { join } = await import("node:path");
  const { extensionRpcSchemas } = await import("../../core/wire/rpc.ts");
  const { root, db, data, host } = extensionFixture();
  const { createExtensionStore } = await import("./extension-store.ts");
  const { createExtensionRpc, createExtensionRpcHandlers } = await import("./extension-rpc.ts");
  const { writePackage } = await import("./testing/extension-package.ts");
  const store = createExtensionStore({ db, dataDir: data, host });
  const owner = { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal } as const;
  const rpc = createExtensionRpcHandlers(createExtensionRpc(store, host));
  const source = writePackage(join(root, "package"), "1.0.0", "owner.echo", "test-kind");
  const staged = extensionRpcSchemas.extension_inspect.output.parse(await rpc.extension_inspect({ source }, owner));
  expect(staged).toMatchObject({
    status: "ready", manifest: { id: "owner.echo", version: "1.0.0" }, permissions: [],
    contributes: { providers: [{ kind: "test-kind" }] },
    platform: { available: true },
  });
  if (staged.status !== "ready") throw new Error("Expected ready stage");
  await rpc.extension_install({ token: staged.token }, owner);
  const next = extensionRpcSchemas.extension_inspect.output.parse(await rpc.extension_inspect({
    source: writePackage(join(root, "next"), "2.0.0", "owner.echo", "test-kind"),
  }, owner));
  if (next.status !== "ready") throw new Error("Expected update stage");
  const installed = extensionRpcSchemas.extension_update.output.parse(await rpc.extension_update({
    id: "owner.echo", token: next.token,
  }, owner));
  expect(installed).toMatchObject({ id: "owner.echo", version: "2.0.0", state: "disabled" });
});

test("inspect returns the native manifest and refusal when the platform has no binary", async () => {
  const { join } = await import("node:path");
  const { readFileSync, writeFileSync } = await import("node:fs");
  const { extensionRpcSchemas } = await import("../../core/wire/rpc.ts");
  const { root, db, data, host } = extensionFixture();
  const { createExtensionStore } = await import("./extension-store.ts");
  const { createExtensionRpc } = await import("./extension-rpc.ts");
  const { writePackage } = await import("./testing/extension-package.ts");
  const store = createExtensionStore({ db, dataDir: data, host });
  const source = writePackage(join(root, "package"));
  const path = join(source.path, "commander-extension.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  const otherPlatform = process.platform === "win32" ? "darwin-arm64" : "win32-arm64";
  manifest.entry = { kind: "native", binaries: { [otherPlatform]: "s36-echo.mjs" } };
  writeFileSync(path, JSON.stringify(manifest));
  const result = extensionRpcSchemas.extension_inspect.output.parse(
    await createExtensionRpc(store, host).extension_inspect({ source }, { kind: "owner" }, new AbortController().signal),
  );
  expect(result).toMatchObject({
    status: "refused", manifest: { id: "owner.echo" }, platform: { available: false },
    refusal: { code: "invalid_archive" },
  });
  expect(result).not.toHaveProperty("token");
});

test("public install and update reject source-only requests", async () => {
  const { join } = await import("node:path");
  const { root, db, data, host } = extensionFixture();
  const { createExtensionStore } = await import("./extension-store.ts");
  const { createExtensionRpc, createExtensionRpcHandlers } = await import("./extension-rpc.ts");
  const { writePackage } = await import("./testing/extension-package.ts");
  const store = createExtensionStore({ db, dataDir: data, host });
  const owner = { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal } as const;
  const rpc = createExtensionRpcHandlers(createExtensionRpc(store, host));
  await store.install(writePackage(join(root, "installed")), owner.experimental_signal);
  await store.enable("owner.echo");
  await expect(rpc.extension_install({ source: writePackage(join(root, "another"), "1.0.0", "other.echo") } as never, owner))
    .rejects.toMatchObject({ code: "invalid" });
  await expect(rpc.extension_update({ id: "owner.echo", source: writePackage(join(root, "update"), "2.0.0") } as never, owner))
    .rejects.toMatchObject({ code: "invalid" });
  expect(store.list().map(({ id, version, state }) => ({ id, version, state })))
    .toEqual([{ id: "owner.echo", version: "1.0.0", state: "enabled" }]);
});

test("a different owner client can redeem the token and the security guide states its scope", async () => {
  const { join } = await import("node:path");
  const { readFileSync } = await import("node:fs");
  const { root, db, data, host } = extensionFixture();
  const { createExtensionStore } = await import("./extension-store.ts");
  const { createExtensionRpc, createExtensionRpcHandlers } = await import("./extension-rpc.ts");
  const { writePackage } = await import("./testing/extension-package.ts");
  const rpc = createExtensionRpcHandlers(createExtensionRpc(createExtensionStore({ db, dataDir: data, host }), host));
  const client = () => ({ experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal }) as const;
  const inspected = await rpc.extension_inspect({ source: writePackage(join(root, "package")) }, client());
  if (inspected.status !== "ready") throw new Error("Expected ready stage");
  await expect(rpc.extension_install({ token: inspected.token }, client())).resolves.toMatchObject({ id: "owner.echo" });
  expect(readFileSync(new URL("../../../docs/security.md", import.meta.url), "utf8"))
    .toContain("Токен действует для владельца хранилища во всех клиентских RPC и не привязан к конкретному окну.");
});
