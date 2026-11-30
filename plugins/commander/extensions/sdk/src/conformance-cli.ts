#!/usr/bin/env node
import { spawn, type ChildProcess } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { Readable, type Writable } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { COMMANDER_EXTENSION_API, negotiateApi, pickBinary } from "../../../src/core/extension/api-version.ts";
import { ExtensionManifest } from "../../../src/core/extension/manifest.ts";
import { Entry } from "../../../src/core/model.ts";
import { canonicalBase64, ResourcePath } from "../../../src/core/path.ts";
import {
  encodeExtMessage, ExtMethods, parseExtResponse, parseFromExtension,
} from "../../../src/core/wire/extension-protocol.ts";
import { FrameDecoder, FRAME_LIMITS, type Frame } from "../../../src/core/wire/frames.ts";

const STDERR_LIMIT = 4096;

const Probe = ExtMethods["provider.probe"].result;
const Read = ExtMethods["provider.read"].request.shape.params;
const ExpectedEntry = Entry.pick({ name: true, kind: true, size: true });
const Fixture = z.strictObject({
  kind: z.string().min(1).optional(),
  config: Read.shape.provider.shape.config.default({}),
  capabilities: Probe.shape.capabilities,
  directories: z.array(z.strictObject({ path: ResourcePath, entries: z.array(ExpectedEntry) })).min(1),
  missing: ResourcePath,
  reads: z.array(z.strictObject({
    path: ResourcePath, offset: Read.shape.offset, length: Read.shape.length,
    base64: z.union([z.literal(""), canonicalBase64(Math.ceil(FRAME_LIMITS.dataMax / 3) * 4)]),
  })).min(1),
}).refine(({ reads }) => reads.some(({ offset, base64 }) => offset !== "0" && base64 !== ""),
  "Expected a non-empty read at a nonzero offset");

type ProviderMethod = Extract<keyof typeof ExtMethods, `provider.${string}`>;
type Params<M extends ProviderMethod> = Omit<z.output<(typeof ExtMethods)[M]["request"]>["params"], "provider">;

class ConformanceError extends Error {}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ConformanceError(message);
}

async function* decode(chunks: AsyncIterable<Buffer>): AsyncGenerator<Frame> {
  const decoder = new FrameDecoder("from-helper");
  for await (const chunk of chunks) yield* decoder.push(chunk);
}

class ProviderPeer {
  private readonly frames: AsyncGenerator<Frame>;
  private id = 0;

  constructor(
    private readonly stdin: Writable,
    protocol: Readable,
    private readonly provider: z.output<typeof Read>["provider"],
  ) {
    this.frames = decode(protocol);
  }

  private async next(): Promise<Frame> {
    const frame = await this.frames.next();
    check(!frame.done, "provider closed its protocol stream");
    return frame.value;
  }

  async hello() {
    this.stdin.write(encodeExtMessage({ type: "hello", api: String(COMMANDER_EXTENSION_API), kinds: ["provider"] }));
    const frame = await this.next();
    check(frame.kind === "control", "expected provider hello");
    const hello = parseFromExtension(frame.json);
    check(hello.type === "hello" && hello.kinds.includes("provider") && negotiateApi(hello.api).ok,
      "provider hello is incompatible");
  }

  async call<M extends ProviderMethod>(method: M, params: Params<M>, maxBytes = 0) {
    const id = ++this.id;
    const request = ExtMethods[method].request.parse({
      type: "request", id, method, params: { ...params, provider: this.provider },
    });
    this.stdin.write(encodeExtMessage(request));
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const frame = await this.next();
      if (frame.kind === "data") {
        size += frame.bytes.length;
        check(method === "provider.read" && frame.reqId === id && size <= maxBytes, "unexpected provider data");
        if (frame.bytes.length) chunks.push(frame.bytes);
        continue;
      }
      check(frame.kind === "control", "unexpected provider frame");
      const message = parseFromExtension(frame.json);
      if (message.type === "event" && message.id === id) continue;
      check(message.type === "response" && message.id === id, "unexpected provider response");
      const response = parseExtResponse(method, message);
      check(!("error" in response), `${method} failed`);
      if (method === "provider.read") {
        check("byteLength" in response.result && response.result.byteLength === size, "read byte count differs");
      }
      return { result: response.result, bytes: Buffer.concat(chunks, size) };
    }
  }
}

function stop(child: ChildProcess) {
  if (process.platform !== "win32" && child.pid) {
    try {
      process.kill(-child.pid, "SIGKILL");
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
  child.kill("SIGKILL");
}

async function conformance(dir: string, stderrTail: (tail: Buffer) => void, fixturePath?: string) {
  const cwd = await realpath(dir);
  const manifest = ExtensionManifest.parse(JSON.parse(await readFile(resolve(cwd, "commander-extension.json"), "utf8")));
  const fixture = Fixture.parse(JSON.parse(await readFile(
    fixturePath ?? resolve(cwd, "commander-conformance.json"), "utf8",
  )));
  check(negotiateApi(manifest.api).ok, "package API is incompatible");
  const providers = manifest.contributes.providers ?? [];
  const kind = fixture.kind ?? (providers.length === 1 ? providers[0].kind : undefined);
  const contribution = providers.find((provider) => provider.kind === kind);
  check(contribution, "select a provider kind declared by the package");

  const node = manifest.entry.kind === "node";
  const main = manifest.entry.kind === "node" ? manifest.entry.main : pickBinary(manifest.entry, process.platform, process.arch);
  check(main, "no executable for this platform");
  const file = await realpath(resolve(cwd, main.replaceAll("\\", "/")));
  const within = relative(cwd, file);
  check(within && within !== ".." && !within.startsWith(".." + sep) && !isAbsolute(within), "entry leaves the package");

  const child = spawn(node ? process.execPath : file, node ? [file] : [], {
    cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME }, detached: process.platform !== "win32",
    stdio: ["pipe", "ignore", "pipe", "pipe"],
  });
  const closed = new Promise<void>((done) => child.once("close", () => done()));
  const { stdin } = child;
  const protocol = child.stdio[3];
  child.on("error", () => protocol?.destroy());
  stdin?.on("error", () => protocol?.destroy());
  let stderr: Buffer = Buffer.alloc(0);
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = Buffer.concat([stderr, chunk.subarray(-STDERR_LIMIT)]).subarray(-STDERR_LIMIT);
  });
  const timer = setTimeout(() => stop(child), 30_000);
  let passed = false;
  try {
    check(stdin && protocol instanceof Readable, "provider protocol pipe unavailable");
    const peer = new ProviderPeer(stdin, protocol, {
      kind: contribution.kind, profileHandle: "conformance", config: fixture.config,
      ...(contribution.address === "none" ? { address: "none" } : {}),
    });
    await peer.hello();
    const { result } = await peer.call("provider.probe", {});
    check(isDeepStrictEqual(result.capabilities, fixture.capabilities), "probe capabilities differ");
    for (const directory of fixture.directories) {
      const entries = new Map(directory.entries.map((entry) => [JSON.stringify(entry.name), entry]));
      check(entries.size === directory.entries.length, "fixture has duplicate names");
      const cursors = new Set<string>();
      let cursor: string | null = null;
      do {
        const page: z.output<(typeof ExtMethods)["provider.list"]["result"]> = (await peer.call("provider.list", { path: directory.path, cursor, limit: 1 })).result;
        check(page.entries.length <= 1, "list exceeded the page limit");
        for (const entry of page.entries) {
          const key = JSON.stringify(entry.name);
          check(isDeepStrictEqual({ name: entry.name, kind: entry.kind, size: entry.size }, entries.get(key)), "listed entries differ");
          entries.delete(key);
        }
        cursor = page.cursor;
        if (cursor !== null) {
          check(page.entries.length > 0 && !cursors.has(cursor), "list cursor did not advance");
          cursors.add(cursor);
        }
      } while (cursor !== null);
      check(entries.size === 0, "list missed entries");
      for (const entry of directory.entries) {
        const path = { segments: [...directory.path.segments, entry.name] };
        const stat = (await peer.call("provider.stat", { path })).result.entry;
        check(stat && isDeepStrictEqual({ name: stat.name, kind: stat.kind, size: stat.size }, entry), "stat entry differs");
      }
    }
    check((await peer.call("provider.stat", { path: fixture.missing })).result.entry === null, "missing entry has stat");
    for (const { base64, ...read } of fixture.reads) {
      const { bytes } = await peer.call("provider.read", { ...read, expect: null }, read.length);
      check(bytes.toString("base64") === base64, "read bytes differ");
    }
    passed = true;
    return contribution.kind;
  } finally {
    clearTimeout(timer);
    stop(child);
    await closed;
    if (!passed) stderrTail(stderr);
  }
}

const [, , command, dir, fixture, ...extra] = process.argv;
if (command !== "conformance" || !dir || extra.length) {
  console.error("Usage: commander-ext conformance <dir> [fixture.json]");
  process.exitCode = 2;
} else {
  let providerStderr: Buffer = Buffer.alloc(0);
  const stderrTail = (tail: Buffer) => { providerStderr = tail; };
  try {
    console.log("Conformance passed: " + await conformance(dir, stderrTail, fixture));
  } catch (error) {
    const message = error instanceof ConformanceError ? error.message : "invalid package, fixture or protocol";
    console.error("Conformance failed: " + message);
    if (providerStderr.length) {
      process.stderr.write("Provider stderr (last 4096 bytes):\n");
      process.stderr.write(providerStderr);
    }
    process.exitCode = 1;
  }
}
