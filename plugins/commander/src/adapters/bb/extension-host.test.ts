import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { createExtensionHost, spawnExtensionProcess, type ExtensionRef, type SpawnFn } from "./extension-host.ts";

it("names the shared output limit journalBytes", async () => {
  const { DEFAULT_HOST_LIMITS } = await import("./extension-host.ts");
  expect(DEFAULT_HOST_LIMITS).toMatchObject({ journalBytes: 32768 });
});

const dir = resolve("tests/fixtures/extensions");
const racingExitFailure = { code: "extension_failed", reason: expect.stringMatching(/^(crashed|protocol_error)$/) };
const children: { process: ChildProcessWithoutNullStreams; closed: Promise<unknown> }[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const child of children.splice(0)) {
    const { pid, exitCode, signalCode } = child.process;
    if (exitCode === null && signalCode === null) {
      if (process.platform !== "win32" && pid) {
        try { process.kill(-pid, "SIGKILL"); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
          child.process.kill("SIGKILL");
        }
      } else {
        child.process.kill("SIGKILL");
      }
    }
    await child.closed;
  }
});

function setup(journalBytes = 1024, runtime = {}) {
  let now = 0;
  const timers = new Map<symbol, { at: number; run(): void }>();
  const launch = vi.fn((command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => {
    const process = spawnExtensionProcess(command, args, options);
    children.push({ process, closed: once(process, "close") });
    return process;
  });
  const host = createExtensionHost({
    spawn: launch, nodePath: process.execPath,
    clock: {
      after(ms, run) {
        const id = Symbol();
        timers.set(id, { at: now + ms, run });
        return () => { timers.delete(id); };
      },
    },
    limits: { requestMs: 100, cancelGraceMs: 20, idleMs: 200, restartBackoffMs: [30, 60], crashThreshold: 3, journalBytes },
    ...runtime,
  });
  const advance = (ms: number) => {
    const until = now + ms;
    while (true) {
      const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > until) break;
      now = next[1].at;
      timers.delete(next[0]);
      next[1].run();
    }
    now = until;
  };
  const stderr = (id: string) => host.journal(id).filter((line) => line.source === "stderr").map((line) => line.text).join("");
  return { host, launch, advance, stderr };
}

function ref(name: string, id = name, version = "1.0.0"): ExtensionRef {
  return { id, version, dir, manifest: {
    id, version, name, api: "1", description: "Fixture", author: "Tests",
    entry: { kind: "node", main: name + ".mjs" }, contributes: {}, permissions: [],
  } };
}

function close(host: ReturnType<typeof createExtensionHost>, ref: ExtensionRef, docId = "doc", signal = new AbortController().signal) {
  return host.call(ref, "viewer.close", { docId }, signal);
}

it("runs echo with the package cwd and only PATH and HOME, then stops it on idle", async () => {
  const { host, launch, advance } = setup();
  await expect(close(host, ref("echo"))).resolves.toEqual({});
  expect(launch).toHaveBeenCalledWith(process.execPath, [resolve(dir, "echo.mjs")], {
    cwd: dir, env: { PATH: process.env.PATH, HOME: process.env.HOME },
  });
  expect(host.state("echo", "1.0.0")).toBe("ready");
  advance(199);
  expect(host.state("echo", "1.0.0")).toBe("ready");
  advance(1);
  await children[0].closed;
  expect(host.state("echo", "1.0.0")).toBe("stopped");
});

it.each(["hang", "ignore-cancel"])("kills %s only after cancellation grace, failing all its requests", async (name) => {
  const { host, advance, stderr } = setup();
  const first = close(host, ref(name)).catch((error: unknown) => error);
  await vi.waitFor(() => expect(stderr(name)).toBe("waiting\n"));
  advance(50);
  const second = close(host, ref(name)).catch((error: unknown) => error);
  await vi.waitFor(() => expect(stderr(name)).toBe("waiting\nwaiting\n"));
  advance(49);
  expect(stderr(name)).toBe("waiting\nwaiting\n");
  advance(1);
  await vi.waitFor(() => expect(stderr(name)).toBe(
    name === "ignore-cancel" ? "waiting\nwaiting\ncancel 1\nignoring\n" : "waiting\nwaiting\ncancel 1\n",
  ));
  advance(19);
  expect(children[0].process.killed).toBe(false);
  const independent = close(host, ref("echo")).catch((error: unknown) => error);
  advance(1);
  for (const result of [first, second]) {
    expect(await result).toMatchObject({ code: "extension_failed", reason: "timeout" });
  }
  await children[0].closed;
  expect(host.state(name, "1.0.0")).toBe("crashed");
  await expect(independent).resolves.toEqual({});
});

it("backs off between consecutive crashes and stops retrying at the threshold", async () => {
  const { host, launch, advance } = setup();
  const fail = () => close(host, ref("crash")).catch((error: unknown) => error);
  expect(await fail()).toMatchObject(racingExitFailure);
  await children[0].closed;
  expect(host.state("crash", "1.0.0")).toBe("stopped");
  const second = fail();
  advance(29);
  expect(launch).toHaveBeenCalledTimes(1);
  advance(1);
  expect(await second).toMatchObject(racingExitFailure);
  await children[1].closed;
  const third = fail();
  advance(59);
  expect(launch).toHaveBeenCalledTimes(2);
  advance(1);
  expect(await third).toMatchObject(racingExitFailure);
  await children[2].closed;
  expect(host.state("crash", "1.0.0")).toBe("crashed");
  expect(await fail()).toMatchObject({ code: "extension_failed", reason: "crashed" });
  expect(launch).toHaveBeenCalledTimes(3);
});

it("retains noisy stdout in the bounded journal and keeps the protocol ready", async () => {
  const { host } = setup(8);
  await expect(close(host, ref("noisy-stdout"), "log")).resolves.toEqual({});
  await vi.waitFor(() => expect(host.journal("noisy-stdout")).toEqual([
    { version: "1.0.0", source: "stdout", text: "9abcdef\n" },
  ]));
  expect(host.state("noisy-stdout", "1.0.0")).toBe("ready");
});

it.each(["garbage", "oversized"])("isolates %s on fd 3", async (docId) => {
  const { host } = setup();
  await expect(close(host, ref("noisy-stdout"), docId)).rejects.toMatchObject({
    code: "extension_failed", reason: "protocol_error",
  });
  await children[0].closed;
  await expect(close(host, ref("echo"))).resolves.toEqual({});
});

it("treats EPERM from killing an exited process group as gone and still fails the call", async () => {
  // macOS answers kill(-pgid) with EPERM when the group holds only zombies (the extension already exited).
  const kill = process.kill.bind(process);
  const spy = vi.spyOn(process, "kill").mockImplementation(((pid: number, signal?: string | number) => {
    if (pid < 0) throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    return kill(pid, signal);
  }) as typeof process.kill);
  try {
    const { host } = setup();
    await expect(close(host, ref("noisy-stdout"), "garbage")).rejects.toMatchObject({
      code: "extension_failed", reason: "protocol_error",
    });
    await children[0].closed;
    expect(host.journal("noisy-stdout")).toContainEqual({
      version: "1.0.0", source: "host", text: "группа процессов не принимает сигнал",
    });
    expect(spy.mock.calls.some(([pid]) => (pid as number) < 0)).toBe(true);
    await expect(close(host, ref("echo"))).resolves.toEqual({});
  } finally { spy.mockRestore(); }
});

it("fails every pending request when a live extension closes fd 3", async () => {
  const { host } = setup();
  const pending = Promise.allSettled([
    close(host, ref("closed-protocol")),
    close(host, ref("closed-protocol")),
  ]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<"host hung">((resolve) => { timer = setTimeout(() => resolve("host hung"), 1500); });
  try {
    const results = await Promise.race([pending, expired]);
    expect(results).toMatchObject([
      { status: "rejected", reason: { code: "extension_failed", reason: "protocol_error" } },
      { status: "rejected", reason: { code: "extension_failed", reason: "protocol_error" } },
    ]);
    await children[0].closed;
    expect(children[0].process.signalCode).toBe("SIGKILL");
  } finally {
    clearTimeout(timer);
    await host.shutdown();
  }
});

it.each([
  { scenario: "exit before EOF", exitAt: 0, reason: "crashed", killed: false },
  { scenario: "exit 19 ms after EOF", exitAt: 19, reason: "crashed", killed: false },
  { scenario: "no exit by 20 ms after EOF", exitAt: null, reason: "protocol_error", killed: true },
] as const)("classifies $scenario with deterministic protocol events", async ({ exitAt, reason, killed }) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const stdio = [new PassThrough(), new PassThrough(), new PassThrough(), new PassThrough()] as const;
  const fake = Object.assign(new EventEmitter(), {
    stdin: stdio[0], stdout: stdio[1], stderr: stdio[2], stdio,
    exitCode: null as number | null,
    signalCode: null,
    kill: vi.fn(() => true),
  });
  // The host receives just the ChildProcess surface it uses. No pid means no OS signals.
  const spawn: SpawnFn = () => fake as unknown as ChildProcessWithoutNullStreams;
  const { host } = setup(1024, { spawn });
  const outcome = close(host, ref("crash")).catch((error: unknown) => error);
  const emitExit = () => {
    fake.exitCode = 17;
    fake.emit("exit", 17, null);
  };
  try {
    if (exitAt === 0) emitExit();
    stdio[3].emit("end");
    stdio[3].emit("close");

    await vi.advanceTimersByTimeAsync(19);
    expect(host.journal("crash")).toEqual([]);
    expect(fake.kill).toHaveBeenCalledTimes(0);
    if (exitAt === 19) emitExit();

    await vi.advanceTimersByTimeAsync(1);
    if (killed) expect(fake.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
    else expect(fake.kill).toHaveBeenCalledTimes(0);

    fake.emit("close");
    await expect(outcome).resolves.toMatchObject({ code: "extension_failed", reason });
    expect(host.journal("crash")).toEqual([{ version: "1.0.0", source: "host", text: reason }]);
  } finally {
    fake.emit("close");
    await host.shutdown();
    vi.useRealTimers();
  }
});

it("rejects future API versions after hello and remembers the refusal", async () => {
  const { host, launch } = setup();
  for (const attempt of [1, 2]) {
    await expect(close(host, ref("api-2"))).rejects.toMatchObject({ code: "extension_failed", reason: "incompatible" });
    expect(launch).toHaveBeenCalledTimes(1);
    expect(host.state("api-2", "1.0.0")).toBe("incompatible");
  }
  await children[0].closed;
});

it("bounds the stderr journal in bytes", async () => {
  const { host, stderr } = setup(8);
  await close(host, ref("echo"), "stderr");
  await vi.waitFor(() => expect(stderr("echo")).toBe("9abcdef\n"));
});

it("sends cancel on abort and rejects the caller immediately", async () => {
  const { host, stderr } = setup();
  const controller = new AbortController();
  const pending = close(host, ref("hang"), "doc", controller.signal).catch((error: unknown) => error);
  await vi.waitFor(() => expect(stderr("hang")).toBe("waiting\n"));
  controller.abort();
  expect(await pending).toMatchObject({ code: "cancelled" });
  await vi.waitFor(() => expect(stderr("hang")).toBe("waiting\ncancel 1\n"));
});

it("drains the old version after its pending call and allows a new version of the same id", async () => {
  const { host, launch } = setup();
  const old = ref("echo");
  const pending = close(host, old);
  const drained = host.drain("echo", "1.0.0");
  await expect(close(host, old)).rejects.toMatchObject({ code: "extension_failed", reason: "disabled" });
  await expect(pending).resolves.toEqual({});
  await drained;
  await children[0].closed;
  await expect(close(host, ref("echo", "echo", "2.0.0"))).resolves.toEqual({});
  expect(host.state("echo", "1.0.0")).toBe("stopped");
  expect(host.state("echo", "2.0.0")).toBe("ready");
  expect(launch).toHaveBeenCalledTimes(2);
});

it("refuses a missing native target or a main path outside the package before spawning", async () => {
  const { host, launch } = setup();
  const missing = ref("missing");
  missing.manifest.entry = { kind: "native", binaries: { "linux-s390x": "bin/main" } };
  await expect(close(host, missing)).rejects.toMatchObject({ code: "extension_failed", reason: "incompatible" });
  const escapes = ref("escapes");
  escapes.manifest.entry = { kind: "node", main: "../outside.mjs" };
  await expect(close(host, escapes)).rejects.toMatchObject({ code: "extension_failed", reason: "modified" });
  expect(launch).not.toHaveBeenCalled();
});

it("dispatches a profile callback only through the active matching call", async () => {
  const { host, stderr } = setup();
  const bytes = new Uint8Array([120]);
  const secret = vi.fn(() => bytes);
  const read = (profileHandle: string, serve?: { secret: typeof secret }) =>
    host.call(ref("echo"), "provider.read", {
      provider: { kind: "fixture", profileHandle, config: {} },
      path: { segments: [] }, offset: "0", length: 0, expect: null,
    }, new AbortController().signal, { serve });
  await expect(Promise.all([read("allowed", { secret }), read("denied")]))
    .resolves.toEqual([{ byteLength: 0 }, { byteLength: 0 }]);
  expect(secret).toHaveBeenCalledExactlyOnceWith({ profileHandle: "allowed" }, expect.any(AbortSignal));
  expect([...bytes]).toEqual([0]);
  await vi.waitFor(() => expect(stderr("echo")).toBe("received fixture value\n"));
});

it("serves a viewer window only through its explicit file handle and returns the requested bytes", async () => {
  const { host, stderr } = setup();
  const read = vi.fn(() => Buffer.from("ok"));
  const window = (fileHandle: string) =>
    host.call(ref("echo"), "viewer.window", { docId: "doc", from: 0, count: 1 },
      new AbortController().signal, { serve: { fileHandle, read } });
  await expect(window("wrong")).resolves.toEqual({ docId: "doc", total: 0, blocks: [] });
  expect(read).not.toHaveBeenCalled();
  await expect(window("file")).resolves.toEqual({ docId: "doc", total: 0, blocks: [] });
  expect(read).toHaveBeenCalledExactlyOnceWith({ fileHandle: "file", offset: "3", length: 2 }, expect.any(AbortSignal));
  await vi.waitFor(() => expect(stderr("echo")).toBe("refused\nok\n"));
});

it.skipIf(process.platform === "win32")("executes the platform entry directly and rejects a symlink outside the package", async () => {
  const { host, launch } = setup();
  const packageDir = await mkdtemp(resolve(tmpdir(), "commander-ext-"));
  try {
    const binary = resolve(packageDir, "entry");
    const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
    await writeFile(binary, "#!/bin/sh\nexec " + quote(process.execPath) + " " + quote(resolve(dir, "echo.mjs")) + "\n", { mode: 0o700 });
    const native = ref("native");
    native.dir = packageDir;
    native.manifest.entry = { kind: "native", binaries: { [process.platform + "-" + process.arch]: "entry" } };
    await expect(close(host, native)).resolves.toEqual({});
    expect(launch).toHaveBeenCalledWith(binary, [], { cwd: packageDir, env: expect.any(Object) });
    await host.drain("native", "1.0.0");

    await symlink(resolve(dir, "echo.mjs"), resolve(packageDir, "outside.mjs"));
    const outside = ref("outside");
    outside.dir = packageDir;
    await expect(close(host, outside)).rejects.toMatchObject({ code: "extension_failed", reason: "modified" });
    expect(launch).toHaveBeenCalledTimes(1);
  } finally {
    await rm(packageDir, { recursive: true, force: true });
  }
});

it("shuts down every slot, cancels in-flight and backoff requests, and rejects new calls", async () => {
  const { host, launch, stderr } = setup();
  await close(host, ref("echo"));
  await expect(close(host, ref("crash"))).rejects.toMatchObject(racingExitFailure);
  await children[1].closed;
  const backoff = close(host, ref("crash")).catch((error: unknown) => error);
  const active = close(host, ref("hang")).catch((error: unknown) => error);
  await vi.waitFor(() => expect(stderr("hang")).toBe("waiting\n"));

  const done = host.shutdown();
  const again = host.shutdown();
  await expect(close(host, ref("other"))).rejects.toMatchObject({ code: "extension_failed", reason: "disabled" });
  await Promise.all([done, again]);
  expect(await active).toMatchObject({ code: "cancelled" });
  expect(await backoff).toMatchObject({ code: "cancelled" });
  expect(children.map(({ process }) => process.exitCode ?? process.signalCode)).toEqual(["SIGKILL", 17, "SIGKILL"]);
  expect(launch).toHaveBeenCalledTimes(3);
});

it.skipIf(process.platform === "win32").each(["timeout", "shutdown"])(
  "stops the process group including the grandchild on %s",
  async (stop) => {
    const { host, advance, stderr } = setup();
    const active = close(host, ref("hang-tree")).catch((error: unknown) => error);
    let grandchild: number | undefined;
    try {
      await vi.waitFor(() => {
        const match = /^grandchild (\d+)\n/.exec(stderr("hang-tree"));
        expect(match).not.toBeNull();
        grandchild = Number(match![1]);
      });
      expect(process.kill(grandchild!, 0)).toBe(true);
      if (stop === "timeout") {
        advance(120);
        expect(await active).toMatchObject({ code: "extension_failed", reason: "timeout" });
      } else {
        await host.shutdown();
        expect(await active).toMatchObject({ code: "cancelled" });
      }
      await children[0].closed;
      await vi.waitFor(() => expect(() => process.kill(grandchild!, 0)).toThrow(/ESRCH/));
    } finally {
      // Clean up even when running against a broken implementation during TDD.
      if (grandchild !== undefined) {
        try { process.kill(grandchild, "SIGKILL"); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
      }
    }
  },
);

it("resets a drained version only after the old child closes", async () => {
  const { host, launch } = setup();
  const old = ref("echo");
  const active = close(host, old);
  const drained = host.drain(old.id, old.version);
  expect(host.reset(old.id, old.version)).toBe(false);
  await expect(active).resolves.toEqual({});
  await drained;
  expect(host.reset(old.id, old.version)).toBe(true);
  await expect(close(host, old)).resolves.toEqual({});
  expect(launch).toHaveBeenCalledTimes(2);
});

it("clears a version's crash threshold on reset", async () => {
  const { host, launch, advance } = setup();
  const crash = ref("crash", "recovered");
  const start = () => close(host, crash).catch((error: unknown) => error);
  expect(await start()).toMatchObject(racingExitFailure);
  await children[0].closed;
  const second = start();
  advance(30);
  expect(await second).toMatchObject(racingExitFailure);
  await children[1].closed;
  const third = start();
  advance(60);
  expect(await third).toMatchObject(racingExitFailure);
  await children[2].closed;
  expect(host.state("recovered", "1.0.0")).toBe("crashed");
  expect(host.reset("recovered", "1.0.0")).toBe(true);
  expect(host.state("recovered", "1.0.0")).toBe("stopped");
  await expect(close(host, ref("echo", "recovered"))).resolves.toEqual({});
  expect(launch).toHaveBeenCalledTimes(4);
});

it("serves two concurrent probes sharing a profile handle and refuses a foreign handle", async () => {
  const { host } = setup();
  const secret = vi.fn(() => new Uint8Array([120]));
  const probe = (askHandle: string) => host.call(ref("echo"), "provider.probe", {
    provider: { kind: "fixture", profileHandle: "shared", config: { askHandle } },
  }, new AbortController().signal, { serve: { secret } });

  await expect(Promise.all([probe("shared"), probe("shared"), probe("foreign")])).resolves.toEqual([
    { capabilities: { read: "yes" } },
    { capabilities: { read: "yes" } },
    { capabilities: { read: "no" } },
  ]);
  expect(secret.mock.calls).toEqual([
    [{ profileHandle: "shared" }, expect.any(AbortSignal)],
    [{ profileHandle: "shared" }, expect.any(AbortSignal)],
  ]);
});

it("passes the chosen PATH and only the allowed environment keys inside the child", async () => {
  vi.stubEnv("S35_TEST_PARENT_MARKER", "fixture-only");
  const { host, stderr } = setup(1024, { path: "/opt/homebrew/bin:/usr/bin:/bin" });
  await close(host, ref("echo"), "env");
  await vi.waitFor(() => expect(stderr("echo")).not.toBe(""));
  expect(JSON.parse(stderr("echo"))).toEqual({
    keys: process.platform === "darwin" ? ["HOME", "PATH", "__CF_USER_TEXT_ENCODING"] : ["HOME", "PATH"],
    markerAbsent: true,
    path: "/opt/homebrew/bin:/usr/bin:/bin",
  });
});

it("reports a crash to neighboring calls when a user cancellation expires", async () => {
  const { host, advance, stderr } = setup();
  const controller = new AbortController();
  const result = close(host, ref("ignore-cancel"), "doc", controller.signal).catch((error: unknown) => error);
  const neighbor = close(host, ref("ignore-cancel")).catch((error: unknown) => error);
  await vi.waitFor(() => expect(stderr("ignore-cancel")).toBe("waiting\nwaiting\n"));
  controller.abort();
  expect(await result).toMatchObject({ code: "cancelled" });
  await vi.waitFor(() => expect(stderr("ignore-cancel")).toBe("waiting\nwaiting\ncancel 1\nignoring\n"));
  advance(20);
  expect(await neighbor).toMatchObject({
    code: "extension_failed", reason: "crashed", message: "процесс расширения остановлен: не ответил на отмену",
  });
  await children[0].closed;
});

it("keeps issued secrets split across stdout chunks out of the journal after the process closes", async () => {
  const { host } = setup();
  const provider = { kind: "fixture-ro", profileHandle: "logs", config: { testSecret: true, echoSecret: true } };
  await host.call(ref("provider-ro"), "provider.probe", { provider }, new AbortController().signal, {
    serve: { secret: () => new TextEncoder().encode('{"token":"fixture-vault-token","extra":"another-fixture-value"}') },
  });
  await host.shutdown();
  const lines = host.journal("provider-ro");
  expect(lines.filter(({ source }) => source === "stdout").map(({ text }) => text).join("") === "out=[hidden secret]\n").toBe(true);
  expect(lines.filter(({ source }) => source === "stderr").map(({ text }) => text).join("") === "provider.probe\nerr=[hidden secret]\n").toBe(true);
});

it.each([
  ["split", "😀", "provider.probe\nмежду\n"],
  ["filtered", "😀.............................Ж[hidden secret]я", "provider.probe\nмежду..............................."],
])("keeps UTF-8 intact across sources and filter tails (%s)", async (journalMode, stdout, stderr) => {
  const { host } = setup();
  const provider = { kind: "fixture-ro", profileHandle: "unicode", config: { testSecret: journalMode === "filtered", journalMode } };
  await host.call(ref("provider-ro"), "provider.probe", { provider }, new AbortController().signal, {
    serve: { secret: () => new TextEncoder().encode('{"token":"fixture-vault-token"}') },
  });
  await host.shutdown();
  const lines = host.journal("provider-ro");
  expect(lines.filter(({ source }) => source === "stdout").map(({ text }) => text).join("") === stdout).toBe(true);
  expect(lines.filter(({ source }) => source === "stderr").map(({ text }) => text).join("")).toBe(stderr);
});

it("warns once about a call lease older than ten minutes and keeps it until release", async () => {
  const { host, advance } = setup();
  const revision = "echo:1.0.0:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const release = host.retain("echo", "1.0.0", { callRevision: revision });
  try {
    await close(host, ref("echo"));
    advance(599_999);
    expect(host.journal("echo")).toEqual([]);
    advance(600_001);
    expect(host.journal("echo")).toEqual([{
      version: "1.0.0", source: "host",
      text: "call lease exceeds 10 minutes: echo:1.0.0:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    }]);
    expect(host.state("echo", "1.0.0")).toBe("ready");
  } finally { release(); }
  advance(200);
  await children[0].closed;
  expect(host.state("echo", "1.0.0")).toBe("stopped");
});
