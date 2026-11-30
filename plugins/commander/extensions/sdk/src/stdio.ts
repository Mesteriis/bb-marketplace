import { closeSync, createWriteStream, fstatSync, openSync, writeSync } from "node:fs";
import { COMMANDER_EXTENSION_API, negotiateApi } from "../../../src/core/extension/api-version.ts";
import {
  encodeExtMessage, parseExtResponse, parseFromHost, parseWindowResponse, type ExtMessage,
} from "../../../src/core/wire/extension-protocol.ts";
import { encodeData, FrameDecoder, ProtocolError, type Frame } from "../../../src/core/wire/frames.ts";
import type { ExtensionImplementation, FileHandle, ViewerDoc } from "./index.ts";

import { tlsLeafEvidence } from "./tls.ts";

const MAX_OPEN_DOCUMENTS = 64;

type Request = Extract<ExtMessage, { type: "request" }>;
type HostRequest = Extract<Request, { method: "host.read" | "host.secret" | "host.tls" }>;
type File = Extract<Request, { method: "viewer.open" }>["params"]["file"];
type Response = Extract<ExtMessage, { type: "response" }>;

function contribution<T>(impls: Record<string, T> | undefined, key: string): T {
  if (!impls || !Object.hasOwn(impls, key)) throw new MissingContribution();
  return impls[key];
}

class MissingContribution extends Error {}
class ClosedDocument extends Error {}
class IncompatibleHost extends ProtocolError {}

interface Callback {
  method: HostRequest["method"];
  limit: number;
  chunks: Uint8Array[];
  length: number;
  resolve(bytes: Uint8Array): void;
  reject(error: unknown): void;
  receive(bytes: Uint8Array): void;
}

class StdioPeer {
  private readonly active = new Map<number, AbortController>();
  private readonly callbacks = new Map<number, Callback>();
  private readonly docs = new Map<string, { file: File; doc: ViewerDoc; total?: number }>();
  private nextCallback = 0;
  private nextDoc = 0;
  private ready = false;
  private stopped = false;

  constructor(
    private readonly implementation: ExtensionImplementation,
    private readonly write: (bytes: Uint8Array) => boolean,
  ) {}

  stop() {
    this.stopped = true;
    for (const controller of this.active.values()) controller.abort();
    this.docs.clear();
  }

  frame(frame: Frame): void {
    if (!this.ready && frame.kind !== "control") throw new ProtocolError("Expected hello");
    if (frame.kind !== "control") {
      const bytes = frame.kind === "secret" ? frame.take() : frame.bytes;
      const callback = this.callbacks.get(frame.reqId);
      if (frame.kind === "secret" && callback?.method !== "host.secret") bytes.fill(0);
      if (!callback) {
        this.checkCallbackId(frame.reqId);
        return;
      }
      if ((frame.kind === "secret") !== (callback.method === "host.secret") || callback.method === "host.tls") {
        throw new ProtocolError("Unexpected callback data");
      }
      callback.receive(bytes);
      return;
    }

    const message = parseFromHost(frame.json);
    if (!this.ready) {
      if (message.type !== "hello") throw new ProtocolError("Expected hello");
      const kinds: ("viewer" | "provider")[] = [];
      if (Object.keys(this.implementation.viewers ?? {}).length) kinds.push("viewer");
      if (Object.keys(this.implementation.providers ?? {}).length) kinds.push("provider");
      this.send({ type: "hello", api: String(COMMANDER_EXTENSION_API), kinds });
      if (!negotiateApi(message.api).ok) throw new IncompatibleHost("Incompatible host API");
      this.ready = true;
      return;
    }

    switch (message.type) {
      case "request": {
        if (this.active.has(message.id)) throw new ProtocolError("Duplicate request id");
        void this.respond(message);
        return;
      }
      case "cancel":
        this.active.get(message.id)?.abort();
        return;
      case "response":
        this.callbackResponse(message);
        return;
      default:
        throw new ProtocolError("Unexpected control message");
    }
  }

  private send(message: ExtMessage) {
    if (!this.stopped) this.write(encodeExtMessage(message));
  }

  private checkCallbackId(id: number) {
    // Responses already in flight can arrive after cancellation revoked the callback.
    if (id < 1 || id > this.nextCallback) throw new ProtocolError("Unknown callback id");
  }

  private callbackResponse(message: Response) {
    this.checkCallbackId(message.id);
    const callback = this.callbacks.get(message.id);
    if (!callback) return;
    const response = parseExtResponse(callback.method, message);
    if ("error" in response) {
      callback.reject(new Error("Host refused the callback"));
    } else if (callback.method === "host.tls") {
      callback.resolve(new Uint8Array());
    } else if (callback.method === "host.secret") {
      if (callback.chunks.length !== 1) throw new ProtocolError("Missing secret data");
      callback.resolve(callback.chunks.pop()!);
    } else {
      if (!("byteLength" in response.result) || response.result.byteLength !== callback.length) {
        throw new ProtocolError("Host read byte count mismatch");
      }
      callback.resolve(Buffer.concat(callback.chunks, callback.length));
    }
  }

  private callback(
    method: "host.read", params: Extract<HostRequest, { method: "host.read" }>["params"], signal: AbortSignal,
  ): Promise<Uint8Array>;
  private callback(
    method: "host.secret", params: Extract<HostRequest, { method: "host.secret" }>["params"], signal: AbortSignal,
  ): Promise<Uint8Array>;
  private callback(
    method: "host.tls", params: Extract<HostRequest, { method: "host.tls" }>["params"], signal: AbortSignal,
  ): Promise<Uint8Array>;
  private async callback(method: HostRequest["method"], params: HostRequest["params"], signal: AbortSignal): Promise<Uint8Array> {
    signal.throwIfAborted();
    const id = ++this.nextCallback;
    const request = encodeExtMessage({ type: "request", id, method, params });
    const chunks: Uint8Array[] = [];
    let detach = () => {};
    try {
      return await new Promise<Uint8Array>((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        detach = () => signal.removeEventListener("abort", abort);
        const callback: Callback = {
          method, chunks, length: 0, resolve, reject,
          limit: "length" in params ? params.length : 0,
          receive(bytes) {
            callback.length += bytes.length;
            if (method === "host.secret" ? chunks.length > 0 : callback.length > callback.limit) {
              if (method === "host.secret") bytes.fill(0);
              throw new ProtocolError("Callback data limit exceeded");
            }
            if (bytes.length) chunks.push(bytes);
          },
        };
        this.callbacks.set(id, callback);
        this.write(request);
      });
    } finally {
      this.callbacks.delete(id);
      detach();
      if (method === "host.secret") for (const chunk of chunks) chunk.fill(0);
    }
  }

  private fileHandle({ fileHandle, ...file }: File, signal: AbortSignal, callbacks: AbortSignal): FileHandle {
    return {
      ...file, signal,
      read: async (offset, length) => {
        if (typeof offset === "number" && !Number.isSafeInteger(offset)) {
          throw new RangeError("Use bigint or a decimal string for large offsets");
        }
        return this.callback("host.read", { fileHandle, offset: String(offset), length }, callbacks);
      },
    };
  }

  private async respond(request: Request): Promise<void> {
    const controller = new AbortController();
    const { signal } = controller;
    const lifetime = new AbortController();
    const callbacks = AbortSignal.any([signal, lifetime.signal]);
    const secrets: Uint8Array[] = [];
    this.active.set(request.id, controller);
    try {
      await this.dispatch(request, signal, callbacks, secrets);
    } catch (error) {
      const missing = error instanceof MissingContribution || error instanceof ClosedDocument;
      const code = signal.aborted ? "cancelled" : missing ? "not_found" : "internal";
      const message = error instanceof ClosedDocument ? "Document is closed" : "Extension request failed";
      // Implementation exceptions may contain profile values or host-local details.
      this.send({ type: "response", id: request.id, error: { code, message } });
    } finally {
      lifetime.abort();
      this.active.delete(request.id);
      for (const secret of secrets) secret.fill(0);
    }
  }

  private async dispatch(request: Request, signal: AbortSignal, callbacks: AbortSignal, secrets: Uint8Array[]) {
    const { id, method, params } = request;
    const reply = (result: unknown) => {
      signal.throwIfAborted();
      const response = parseExtResponse(method, { type: "response", id, result });
      this.send(response);
    };
    switch (method) {
      case "viewer.open": {
        const viewer = contribution(this.implementation.viewers, params.viewerId);
        const doc = await viewer.open(this.fileHandle(params.file, signal, callbacks));
        const docId = String(++this.nextDoc);
        const total = doc.total ?? (doc.window ? undefined : doc.blocks.length);
        reply({ docId, blocks: doc.blocks, ...(total === undefined ? {} : { total }),
          ...(doc.totalLines === undefined ? {} : { totalLines: doc.totalLines }) });
        this.docs.set(docId, { file: params.file, doc, total });
        if (this.docs.size > MAX_OPEN_DOCUMENTS) {
          const oldest = this.docs.keys().next();
          if (!oldest.done) this.docs.delete(oldest.value);
        }
        return;
      }
      case "viewer.window": {
        const view = this.docs.get(params.docId);
        if (!view) throw new ClosedDocument();
        const { from, count, docId } = params;
        const blocks = view.doc.window
          ? await view.doc.window(from, count, this.fileHandle(view.file, signal, callbacks))
          : view.doc.blocks.slice(from, from + count);
        const result = { docId, blocks, ...(view.total === undefined ? {} : { total: view.total }),
          ...(view.doc.totalLines === undefined ? {} : { totalLines: view.doc.totalLines }) };
        parseWindowResponse(params, view.total, { type: "response", id, result });
        reply(result);
        return;
      }
      case "viewer.close":
        this.docs.delete(params.docId);
        reply({});
        return;
      case "host.read":
      case "host.secret":
      case "host.tls":
        throw new ProtocolError("Unexpected host request");
      default: {
        const impl = contribution(this.implementation.providers, params.provider.kind);
        let secret: Promise<Uint8Array> | undefined;
        const provider = {
          ...params.provider,
          confirmTls: async (socket: import("node:tls").TLSSocket) => {
            await this.callback("host.tls", { ...tlsLeafEvidence(socket), profileHandle: params.provider.profileHandle }, callbacks);
          },
          secret: (evidence?: import("./tls.ts").TlsLeafEvidence) => {
            callbacks.throwIfAborted();
            return secret ??= this.callback("host.secret", { ...evidence, profileHandle: params.provider.profileHandle }, callbacks)
              .then((bytes) => {
                if (callbacks.aborted) {
                  bytes.fill(0);
                  callbacks.throwIfAborted();
                }
                secrets.push(bytes);
                return bytes;
              });
          },
        };
        switch (method) {
          case "provider.probe": reply(await impl.probe({ provider }, signal)); return;
          case "provider.list": reply(await impl.list({ ...params, provider }, signal)); return;
          case "provider.stat": reply(await impl.stat({ ...params, provider }, signal)); return;
          case "provider.read": {
            const bytes = await impl.read({ ...params, provider }, signal);
            signal.throwIfAborted();
            if (!(bytes instanceof Uint8Array) || bytes.length > params.length) throw new ProtocolError("Read limit exceeded");
            if (bytes.length) this.write(encodeData(id, bytes));
            reply({ byteLength: bytes.length });
          }
        }
      }
    }
  }
}

function exitWithDiagnostic(message: string): never {
  try {
    writeSync(2, message + "\n");
  } finally {
    process.exit(1);
  }
}

let started = false;

export function runStdio(implementation: ExtensionImplementation): void {
  if (started) throw new Error("The extension stdio loop is already running");
  started = true;
  let protocolFd = 3;
  try {
    const fd = fstatSync(3);
    if (!fd.isSocket() && !fd.isFIFO()) throw new Error("Expected protocol pipe");
    // Node may allocate its own read-only descriptor at 3 when not launched by Commander.
    writeSync(3, new Uint8Array(0));
    if (process.platform === "darwin") {
      // Node opens the duplicate with CLOEXEC. Linux cannot reopen a socket via /dev/fd;
      // the Node executable marks inherited descriptors non-inheritable at startup.
      protocolFd = openSync("/dev/fd/3", "w");
      closeSync(3);
    }
  } catch {
    exitWithDiagnostic("Extension protocol requires writable fd 3");
  }
  const output = createWriteStream("", { fd: protocolFd });
  const peer = new StdioPeer(implementation, (bytes) => output.write(bytes));
  const decoder = new FrameDecoder("from-adapter");

  const stopReading = () => {
    peer.stop();
    process.stdin.off("data", receive);
    process.stdin.pause();
  };
  const fail = (reason: string) => exitWithDiagnostic("Extension stdio protocol failed: " + reason);
  const receive = (chunk: Buffer) => {
    try {
      for (const frame of decoder.push(chunk)) peer.frame(frame);
    } catch (error) {
      if (error instanceof IncompatibleHost) {
        stopReading();
        output.end(() => fail(error.message));
        return;
      }
      fail(error instanceof ProtocolError ? error.message : "Invalid message");
    }
  };
  process.stdin.on("data", receive);
  process.stdin.once("end", () => {
    stopReading();
    output.end();
  });
  process.stdin.once("error", () => fail("Unable to read stdin"));
  output.once("error", () => fail("Unable to write fd 3"));
}
