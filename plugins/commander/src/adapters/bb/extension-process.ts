import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { z } from "zod";
import { CommanderError, ErrorCode, type ERROR_REASONS } from "../../core/errors.ts";
import { COMMANDER_EXTENSION_API, negotiateApi } from "../../core/extension/api-version.ts";
import {
  encodeExtMessage, ExtMethods, parseExtResponse, parseFromExtension, parseFromHost, parseWindowResponse,
  type ExtMessage, type ExtMethod,
} from "../../core/wire/extension-protocol.ts";
import { encodeData, encodeSecret, FrameDecoder, ProtocolError, type Frame } from "../../core/wire/frames.ts";
import { ExtensionJournalFilter } from "./extension-journal-filter.ts";
import type { CallOptions, Clock, HostLimits } from "./extension-host.ts";

type Request = Extract<ExtMessage, { type: "request" }>;
type HostRead = z.infer<typeof ExtMethods["host.read"]["request"]>;
type HostSecret = z.infer<typeof ExtMethods["host.secret"]["request"]>;
type HostTls = z.infer<typeof ExtMethods["host.tls"]["request"]>;
type HostCallback = HostRead | HostSecret | HostTls;
type Response = Extract<ExtMessage, { type: "response" }>;

export interface HostServe {
  providerRevision?: string;
  tls?(params: HostTls["params"], signal: AbortSignal): void | Promise<void>;
  /** The open document's file handle, required when a viewer.window call needs host.read. */
  fileHandle?: string;
  /** Authorize the file handle and return at most length bytes, starting at offset. */
  read?(params: HostRead["params"], signal: AbortSignal): Uint8Array | Promise<Uint8Array>;
  /** Authorize the profile handle and transfer ownership of the UTF-8 bytes to the host. */
  secret?(params: HostSecret["params"], signal: AbortSignal): Uint8Array | Promise<Uint8Array>;
}

export type ExtensionFailure = (typeof ERROR_REASONS.extension_failed)[number];

export function extensionFailed(reason: ExtensionFailure, message = "Extension request failed") {
  return new CommanderError("extension_failed", message, false, reason);
}

export function cancelled() {
  return new CommanderError("cancelled", "Extension request cancelled");
}

interface Pending {
  message: Request;
  wire: Uint8Array;
  options: CallOptions;
  resolve(value: unknown): void;
  reject(error: CommanderError): void;
  detachAbort(): void;
  clearTimer(): void;
  phase: "queued" | "sent" | "timeout" | "cancelled";
  bytes: number;
}

interface Hooks {
  ready(): void;
  success(): void;
  idle(): void;
  failed(reason: ExtensionFailure): void;
  output(source: "stdout" | "stderr", text: string): void;
}

const PROTOCOL_EOF_GRACE_MS = 20;
const MAX_PENDING_WRITES = 8 * 1024 * 1024;

export class ExtensionProcess {
  readonly closed: Promise<void>;
  private readonly journal: ExtensionJournalFilter;
  private readonly decoder = new FrameDecoder("from-helper");
  private readonly pending = new Map<number, Pending>();
  private readonly serving = new Map<number, { request: HostCallback; abort: AbortController }>();
  private nextId = 0;
  private ready = false;
  private kinds: readonly string[] = [];
  private stopped = false;

  get stopping() {
    return this.stopped;
  }

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly clock: Clock,
    private readonly limits: HostLimits,
    private readonly hooks: Hooks,
    private readonly providerRevision?: string,
  ) {
    const decoders = { stdout: new TextDecoder("utf-8", { ignoreBOM: true }), stderr: new TextDecoder("utf-8", { ignoreBOM: true }) };
    this.journal = new ExtensionJournalFilter((source, bytes) => hooks.output(source, decoders[source].decode(bytes, { stream: true })));
    this.closed = new Promise((resolve) => child.once("close", () => {
      this.journal.close();
      hooks.output("stdout", decoders.stdout.decode());
      hooks.output("stderr", decoders.stderr.decode());
      if (!this.stopping) this.fail("crashed", false);
      resolve();
    }));
    // Descendants can keep stdio open after the extension exits.
    child.once("exit", () => { if (!this.stopping) this.killGroup(); });
    child.on("error", () => this.fail("crashed"));
    child.stdin.on("error", () => this.fail("crashed"));
    child.stdout.on("error", () => this.fail("crashed"));
    child.stderr.on("error", () => this.fail("crashed"));
    child.stdout.on("data", (chunk: Buffer) => this.journal.write("stdout", chunk));
    child.stderr.on("data", (chunk: Buffer) => this.journal.write("stderr", chunk));
    const protocol = child.stdio[3];
    if (protocol) {
      protocol.on("data", (chunk: Buffer) => this.receive(chunk));
      protocol.on("error", () => this.fail("crashed"));
      let eof: ReturnType<typeof setTimeout> | undefined;
      const protocolEnded = () => {
        if (eof || this.stopping || child.exitCode !== null || child.signalCode !== null) return;
        // The pipe can report EOF before Node publishes a simultaneous child exit.
        eof = setTimeout(() => this.fail("protocol_error"), PROTOCOL_EOF_GRACE_MS);
      };
      child.once("exit", () => clearTimeout(eof));
      child.once("close", () => clearTimeout(eof));
      protocol.once("end", protocolEnded);
      protocol.once("close", protocolEnded);
    } else {
      // An injected spawner must provide all four channels.
      queueMicrotask(() => this.fail("crashed"));
    }
  }

  start() {
    this.send({ type: "hello", api: String(COMMANDER_EXTENSION_API), kinds: ["viewer", "provider"] });
  }

  get busy() {
    return this.pending.size > 0;
  }

  call(method: string, params: unknown, signal: AbortSignal, options: CallOptions): Promise<unknown> {
    const id = ++this.nextId;
    let message: Request;
    let wire: Uint8Array;
    try {
      const parsed = parseFromHost({ type: "request", id, method, params });
      if (parsed.type !== "request") throw new ProtocolError("Expected request");
      message = parsed;
      wire = encodeExtMessage(message);
    } catch {
      return Promise.reject(extensionFailed("protocol_error"));
    }

    return new Promise((resolve, reject) => {
      const abort = () => this.cancel(id, "cancelled");
      const pending: Pending = {
        message, wire, options, resolve, reject, bytes: 0, phase: "queued",
        clearTimer: this.clock.after(this.limits.requestMs, () => this.cancel(id, "timeout")),
        detachAbort: () => signal.removeEventListener("abort", abort),
      };
      this.pending.set(id, pending);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      else if (this.ready) this.dispatch(pending);
    });
  }

  stop() {
    if (this.stopping) return;
    this.stopped = true;
    if (!this.killGroup()) this.child.kill("SIGKILL");
  }

  shutdown() {
    this.stop();
    this.rejectPending(cancelled());
  }

  private killGroup(): boolean {
    const { pid } = this.child;
    if (process.platform === "win32" || !pid) return false;
    try {
      return process.kill(-pid, "SIGKILL");
    } catch (error) {
      // ESRCH: the group is gone. EPERM: macOS answers so when the group holds only zombies (the
      // extension already exited). Both mean nothing is left to kill; the caller falls back to the child.
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ESRCH" || code === "EPERM") return false;
      throw error;
    }
  }

  private cancel(id: number, phase: "timeout" | "cancelled") {
    const pending = this.pending.get(id);
    if (!pending || pending.phase === "cancelled") return;
    const queued = pending.phase === "queued";
    if (phase === "cancelled" && pending.phase === "timeout") {
      pending.phase = phase;
      pending.reject(cancelled());
      return;
    }
    pending.phase = phase;
    pending.clearTimer();
    this.revokeCallbacks();
    if (phase === "cancelled") pending.reject(cancelled());
    if (queued && phase === "cancelled") {
      this.finish(pending);
      return;
    }
    // A process stuck in hello gets the same grace window as a dispatched request.
    pending.clearTimer = this.clock.after(this.limits.cancelGraceMs, () => {
      if (phase === "timeout") this.fail("timeout");
      else this.fail("crashed", true, "процесс расширения остановлен: не ответил на отмену");
    });
    if (!queued) this.send({ type: "cancel", id });
  }

  private finish(pending: Pending) {
    this.pending.delete(pending.message.id);
    pending.clearTimer();
    pending.detachAbort();
    this.revokeCallbacks();
    if (!this.busy && !this.stopping) this.hooks.idle();
  }

  private fail(reason: ExtensionFailure, kill = true, message?: string) {
    if (this.stopping) return;
    if (kill) this.stop();
    else this.stopped = true;
    this.hooks.failed(reason);
    this.rejectPending(extensionFailed(reason, message));
  }

  private rejectPending(error: CommanderError) {
    for (const pending of this.pending.values()) {
      this.finish(pending);
      pending.reject(error);
    }
  }

  private dispatch(pending: Pending) {
    if (!this.kinds.includes(pending.message.method.split(".")[0])) {
      this.finish(pending);
      pending.reject(extensionFailed("incompatible"));
      return;
    }
    pending.phase = "sent";
    this.write(pending.wire);
  }

  private send(message: ExtMessage) {
    this.write(encodeExtMessage(message));
  }

  private write(bytes: Uint8Array, release?: () => void): boolean {
    if (this.stopping) {
      release?.();
      return false;
    }
    if (this.child.stdin.writableLength + bytes.length > MAX_PENDING_WRITES) {
      release?.();
      this.fail("protocol_error");
      return false;
    }
    try {
      this.child.stdin.write(bytes, (error) => {
        release?.();
        if (error) this.fail("crashed");
      });
      return true;
    } catch {
      release?.();
      this.fail("crashed");
      return false;
    }
  }

  private receive(chunk: Buffer) {
    if (this.stopping) return;
    try {
      for (const frame of this.decoder.push(chunk)) {
        if (this.stopping) break;
        this.frame(frame);
      }
    } catch {
      this.fail("protocol_error");
    }
  }

  private frame(frame: Frame) {
    if (frame.kind === "data") {
      const pending = this.pending.get(frame.reqId);
      if (pending?.message.method !== "provider.read" || pending.phase === "queued") {
        throw new ProtocolError("Unexpected data frame");
      }
      if (pending.phase !== "sent") return;
      pending.bytes += frame.bytes.length;
      if (pending.bytes > (pending.message.params as ReadParams).length) throw new ProtocolError("Read limit exceeded");
      try {
        pending.options.onData?.(frame.bytes);
      } catch {
        this.cancel(frame.reqId, "cancelled");
      }
      return;
    }

    if (frame.kind !== "control") throw new ProtocolError("Unexpected frame");
    const message = parseFromExtension(frame.json);
    if (!this.ready) {
      if (message.type !== "hello") throw new ProtocolError("Expected hello");
      if (!negotiateApi(message.api).ok) {
        this.fail("incompatible");
        return;
      }
      this.kinds = message.kinds;
      this.ready = true;
      this.hooks.ready();
      for (const pending of this.pending.values()) {
        if (pending.phase === "queued" && !this.stopping) this.dispatch(pending);
      }
      return;
    }
    switch (message.type) {
      case "request":
        if (message.method !== "host.read" && message.method !== "host.secret" && message.method !== "host.tls") throw new ProtocolError("Unexpected request");
        this.serve(message);
        return;
      case "cancel":
        this.serving.get(message.id)?.abort.abort();
        return;
      case "response":
      case "event": {
        const pending = this.pending.get(message.id);
        if (!pending || pending.phase === "queued") throw new ProtocolError("Unknown request id");
        if (message.type === "response") this.response(pending, message);
        return;
      }
      default:
        throw new ProtocolError("Unexpected hello");
    }
  }

  private response(pending: Pending, message: Response) {
    const request = pending.message;
    const response = request.method === "viewer.window"
      ? parseWindowResponse(request.params as WindowParams, undefined, message)
      : parseExtResponse(request.method as ExtMethod, message);
    const phase = pending.phase;
    if (phase === "sent" && request.method === "provider.read" && !("error" in response)) {
      if (!("byteLength" in response.result) || response.result.byteLength !== pending.bytes) {
        throw new ProtocolError("Read byte count mismatch");
      }
    }
    this.finish(pending);
    if (phase === "timeout") pending.reject(extensionFailed("timeout"));
    if (phase === "sent") {
      if ("error" in response) {
        const code = ErrorCode.safeParse(response.error.code);
        pending.reject(code.success
          ? new CommanderError(code.data, "Extension refused the request")
          : extensionFailed("protocol_error"));
      } else {
        this.hooks.success();
        pending.resolve(response.result);
      }
    }
  }

  private serve(request: HostCallback) {
    if (this.serving.has(request.id)) throw new ProtocolError("Duplicate callback id");
    const grant = this.grantFor(request);
    if (!grant || !this.kinds.includes(request.method === "host.read" ? "viewer" : "provider")
      || this.serving.size >= this.pending.size) {
      this.deny(request.id);
      return;
    }
    void this.serveGranted(request, grant);
  }

  private grantFor(request: HostCallback): HostServe | undefined {
    if (this.stopping) return undefined;
    for (const pending of this.pending.values()) {
      const grant = pending.options.serve;
      if (request.method !== "host.read" && grant?.providerRevision !== this.providerRevision) continue;
      if ((request.method === "host.read" ? grant?.read : request.method === "host.tls" ? grant?.tls : grant?.secret) && matchesHandle(pending, request)) {
        return grant;
      }
    }
    return undefined;
  }

  private revokeCallbacks() {
    for (const { request, abort } of this.serving.values()) {
      if (!this.grantFor(request)) abort.abort();
    }
  }

  private deny(id: number) {
    this.send({ type: "response", id, error: { code: "permission_denied", message: "Host request refused" } });
  }

  private async serveGranted(request: HostCallback, serve: HostServe) {
    const callback = new AbortController();
    this.serving.set(request.id, { request, abort: callback });
    try {
      if (request.method === "host.tls") {
        await serve.tls?.(request.params, callback.signal);
        if (!callback.signal.aborted) this.send({ type: "response", id: request.id, result: {} });
        return;
      }
      const bytes = request.method === "host.read"
        ? await serve.read?.(request.params, callback.signal)
        : await serve.secret?.(request.params, callback.signal);
      if (request.method === "host.secret") {
        try {
          if (bytes && !callback.signal.aborted) {
            const wire = encodeSecret(request.id, bytes);
            this.journal.remember(bytes);
            // The stream retains the frame until its write callback.
            if (this.write(wire, () => wire.fill(0))) {
              this.send({ type: "response", id: request.id, result: {} });
            }
            return;
          }
        } finally {
          bytes?.fill(0);
        }
      } else if (bytes && bytes.length <= request.params.length && !callback.signal.aborted) {
        this.write(encodeData(request.id, bytes));
        this.send({ type: "response", id: request.id, result: { byteLength: bytes.length } });
        return;
      }
      if (!callback.signal.aborted) this.deny(request.id);
    } catch {
      if (!callback.signal.aborted) this.deny(request.id);
    } finally {
      this.serving.delete(request.id);
    }
  }
}

type ReadParams = z.infer<typeof ExtMethods["provider.read"]["request"]>["params"];
type WindowParams = z.infer<typeof ExtMethods["viewer.window"]["request"]>["params"];

function matchesHandle(pending: Pending, request: HostCallback): boolean {
  if (pending.phase !== "sent") return false;
  const { method, params } = pending.message;
  if (request.method === "host.read") {
    if (method === "viewer.window") return pending.options.serve?.fileHandle === request.params.fileHandle;
    return method === "viewer.open" && (params as z.infer<typeof ExtMethods["viewer.open"]["request"]>["params"])
      .file.fileHandle === request.params.fileHandle;
  }
  return method.startsWith("provider.") && (params as ReadParams).provider.profileHandle === request.params.profileHandle;
}
