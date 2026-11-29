import { CommanderError, CommanderErrorShape } from "../../core/errors.ts";
import {
  FRAME_LIMITS, FrameDecoder, ProtocolError, encodeControl, encodeData, encodeSecret, type Frame,
} from "../../core/wire/archive-protocol.ts";
import { SMB_PROTOCOL_VERSION, SmbHello } from "../../core/wire/smb-protocol.ts";
import type { IntegrityResult } from "./archive-helper-integrity.ts";

/** What the client needs from a child process (a Node ChildProcessWithoutNullStreams fits). */
export interface SmbHelperProcess {
  stdin: { write(chunk: Uint8Array, callback?: () => void): unknown; end(): unknown };
  stdout: { on(event: "data", listener: (chunk: Buffer) => void): unknown };
  stderr: { on(event: "data", listener: (chunk: Buffer) => void): unknown };
  pid?: number | undefined;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

export interface SmbHelperOptions {
  binPath: string;
  helperVersion: string;
  platform: string;
  arch: string;
  spawn(command: string, args: string[], options: { env: Record<string, string> }): SmbHelperProcess;
  /** The SHA-256 check against bin/SHA256SUMS: runs before EVERY spawn. */
  integrity(binPath: string): IntegrityResult;
  handshakeTimeoutMs?: number;
  /** A request fails when the helper sends no frame for this long (a connect may take its own timeout). */
  requestTimeoutMs?: number;
  /** A request ends within this time however many frames the helper keeps sending (data and secret frames do not extend it). */
  requestDeadlineMs?: number;
  killGraceMs?: number;
  /** Resident memory watchdog; omitted = off. */
  rssLimitBytes?: number;
  readRss?: (pid: number) => Promise<number | null>;
  rssPollMs?: number;
}

export interface SmbHelperResult {
  json: Record<string, unknown> & { t: string };
  data: Uint8Array[];
}

export interface SmbRequestOptions {
  signal?: AbortSignal;
  /** A payload sent as a data frame right after the control frame (write). */
  data?: Uint8Array;
  /** Called when the helper asks for the secret (connect); the returned bytes are wiped after sending. */
  secret?: () => Promise<Uint8Array>;
}

type Pending = {
  req: number;
  body: Record<string, unknown>;
  options: SmbRequestOptions;
  resolve(result: SmbHelperResult): void;
  reject(error: unknown): void;
  data: Uint8Array[];
  timer: ReturnType<typeof setTimeout> | null;
  abortListener: (() => void) | null;
  /** True once the request frame has gone out: a failure after that leaves the outcome unknown for a mutation. */
  sent: boolean;
  /** Data the request may receive in total (a read: the length it asked for; everything else: none) and what came so far. */
  maxData: number;
  gotData: number;
  frames: number;
  /** The helper asked for the secret already: it may ask once per connect. */
  secretAsked: boolean;
  deadline: ReturnType<typeof setTimeout> | null;
};

const STDERR_MAX = 64 * 1024;
const CHILD_ENV = { PATH: "/usr/bin:/bin" };

const unavailable = () =>
  new CommanderError("unsupported", "SMB is unavailable: no helper for this platform", false, "archives_unavailable");
export const helperCrashed = (message = "SMB helper stopped") =>
  new CommanderError("internal", message, true, "helper_crashed");
const protocolError = () => new CommanderError("internal", "SMB helper protocol error", true, "protocol_error");

/** What the provider needs from a helper: tests wrap it to count requests and to hold one in flight. */
export interface SmbHelperPort {
  readonly alive: boolean;
  start(): Promise<void>;
  request(body: Record<string, unknown> & { t: string }, options?: SmbRequestOptions): Promise<SmbHelperResult>;
  close(): Promise<void>;
}

/** The helper process of one SMB endpoint: spawn after the checksum check, frames, cancel, memory watchdog. */
export class SmbHelperClient implements SmbHelperPort {
  private proc: SmbHelperProcess | null = null;
  private decoder = new FrameDecoder("from-helper");
  private cancels = new Set<number>();
  private helloWaiter: { resolve(h: SmbHello): void; reject(e: unknown): void } | null = null;
  private current: Pending | null = null;
  private queue: Pending[] = [];
  private nextReq = 1;
  private dead: CommanderError | null = null;
  private stderr = "";
  private exited: Promise<void> | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: SmbHelperOptions) {}

  get alive(): boolean {
    return this.proc !== null && this.dead === null;
  }

  stderrTail(): string {
    return this.stderr;
  }

  async start(): Promise<void> {
    const { platform, arch, binPath } = this.options;
    if (platform !== "darwin" || arch !== "arm64") throw unavailable();
    const integrity = this.options.integrity(binPath);
    if (!integrity.ok) {
      throw new CommanderError("internal", "SMB helper failed its checksum check", false, "helper_checksum_failed");
    }
    const proc = this.options.spawn(binPath, [], { env: { ...CHILD_ENV } });
    this.proc = proc;
    this.exited = new Promise((resolve) => proc.on("exit", () => resolve()));
    proc.stdout.on("data", (chunk) => this.onData(chunk));
    proc.stderr.on("data", (chunk) => {
      this.stderr = (this.stderr + chunk.toString("utf8")).slice(-STDERR_MAX);
    });
    proc.on("exit", () => this.onExit());
    proc.on("error", () => this.onExit());
    const hello = new Promise<SmbHello>((resolve, reject) => {
      this.helloWaiter = { resolve, reject };
    });
    const timer = setTimeout(() => this.fatal(helperCrashed("SMB helper did not answer the handshake")),
      this.options.handshakeTimeoutMs ?? 5000);
    try {
      const message = await hello;
      if (message.protocol !== SMB_PROTOCOL_VERSION || message.helper !== this.options.helperVersion) {
        const error = new CommanderError("internal", "SMB helper version does not match", false, "helper_version_mismatch");
        this.fatal(error);
        throw error;
      }
      this.startWatchdog();
    } finally {
      clearTimeout(timer);
    }
  }

  request(body: Record<string, unknown> & { t: string }, options: SmbRequestOptions = {}): Promise<SmbHelperResult> {
    if (this.dead) return Promise.reject(this.dead);
    return new Promise((resolve, reject) => {
      const pending: Pending = {
        req: this.nextReq++, body, options, resolve, reject, data: [], timer: null, abortListener: null, sent: false,
        maxData: body.t === "read" && typeof body.length === "number" && Number.isInteger(body.length) && body.length > 0 ? body.length : 0,
        gotData: 0, frames: 0, secretAsked: false, deadline: null,
      };
      this.queue.push(pending);
      this.pump();
    });
  }

  /** True when the request was sent and no answer came: a mutation in that state has an unknown outcome. */
  async close(): Promise<void> {
    if (!this.proc || this.dead) return;
    this.dead = helperCrashed("SMB helper is closed");
    this.stopWatchdog();
    this.failAll(this.dead);
    await this.terminate();
  }

  private pump(): void {
    if (this.current || this.queue.length === 0 || !this.proc || this.dead) return;
    const pending = this.queue.shift()!;
    this.current = pending;
    const { signal } = pending.options;
    if (signal) {
      if (signal.aborted) {
        this.current = null;
        pending.reject(signal.reason ?? new CommanderError("cancelled", "Cancelled"));
        this.pump();
        return;
      }
      pending.abortListener = () => {
        const id = this.nextReq++;
        this.cancels.add(id);
        this.send({ t: "cancel", req: id, target: pending.req });
      };
      signal.addEventListener("abort", pending.abortListener, { once: true });
    }
    this.arm(pending);
    pending.deadline = setTimeout(() => this.fatal(helperCrashed("SMB helper exceeded the request time limit")), this.options.requestDeadlineMs ?? 300_000);
    this.send({ ...pending.body, req: pending.req });
    pending.sent = true;
    if (pending.options.data) {
      try {
        this.proc?.stdin.write(encodeData(pending.req, pending.options.data));
      } catch {
        this.fatal(helperCrashed());
      }
    }
  }

  private arm(pending: Pending, ms = this.options.requestTimeoutMs ?? 30_000): void {
    if (pending.timer) clearTimeout(pending.timer);
    pending.timer = setTimeout(() => this.fatal(helperCrashed("SMB helper timed out")), ms);
  }

  private finish(pending: Pending): void {
    if (pending.timer) clearTimeout(pending.timer);
    if (pending.deadline) clearTimeout(pending.deadline);
    if (pending.abortListener) pending.options.signal?.removeEventListener("abort", pending.abortListener);
    if (this.current === pending) this.current = null;
  }

  private send(message: Record<string, unknown>): void {
    try {
      this.proc?.stdin.write(encodeControl(message));
    } catch {
      this.fatal(helperCrashed());
    }
  }

  private onData(chunk: Buffer): void {
    let frames: Frame[];
    try {
      frames = this.decoder.push(chunk);
    } catch (error) {
      if (error instanceof ProtocolError) this.fatal(protocolError());
      else throw error;
      return;
    }
    for (const frame of frames) {
      if (this.dead) return;
      this.onFrame(frame);
    }
  }

  private onFrame(frame: Frame): void {
    if (frame.kind === "secret") return this.fatal(protocolError());
    if (this.helloWaiter) {
      const waiter = this.helloWaiter;
      this.helloWaiter = null;
      const parsed = frame.kind === "control" ? SmbHello.safeParse(frame.json) : null;
      if (!parsed?.success) {
        const error = protocolError();
        waiter.reject(error);
        return this.fatal(error);
      }
      waiter.resolve(parsed.data);
      return;
    }
    if (frame.kind === "control" && typeof frame.json.req === "number" && this.cancels.has(frame.json.req)
        && (frame.json.t === "ok" || frame.json.t === "err")) {
      this.cancels.delete(frame.json.req);
      return;
    }
    const pending = this.current;
    if (frame.kind === "control" && frame.json.t === "hello") return this.fatal(protocolError());
    if (!pending) return this.fatal(protocolError());
    if (frame.kind === "data") {
      if (frame.reqId !== pending.req) return this.fatal(protocolError());
      // Data belongs to a read and may not exceed what it asked for: a helper cannot make the client buffer without bound.
      // Only a pending read takes data (by the type of the request), never an empty frame, and at most as many frames as the bytes
      // it asked for can need (the helper sends frames of up to the frame limit).
      pending.gotData += frame.bytes.length;
      pending.frames++;
      if (pending.maxData === 0 || frame.bytes.length === 0 || pending.gotData > pending.maxData
          || pending.frames > Math.ceil(pending.maxData / FRAME_LIMITS.dataMax) + 1) return this.fatal(protocolError());
      pending.data.push(frame.bytes);
      this.arm(pending);
      return;
    }
    const json = frame.json as SmbHelperResult["json"];
    if (typeof json.t !== "string" || json.req !== pending.req) return this.fatal(protocolError());
    if (json.t === "need_secret") {
      // The secret is requested only by connect; any other request asking for it is a breach.
      if (pending.body.t !== "connect" || pending.secretAsked) return this.fatal(protocolError());
      pending.secretAsked = true;
      this.arm(pending);
      void this.answerSecret(pending);
      return;
    }
    this.arm(pending);
    if (json.t === "ok") {
      this.finish(pending);
      pending.resolve({ json, data: pending.data });
      this.pump();
      return;
    }
    if (json.t === "err") {
      const shape = CommanderErrorShape.safeParse({
        code: json.code, message: json.message, retryable: false, ...(json.reason === undefined ? {} : { reason: json.reason }),
      });
      if (!shape.success) {
        // A code or reason outside the closed sets of this build: the code decides, the reason is dropped.
        const code = CommanderErrorShape.shape.code.safeParse(json.code);
        if (!code.success || typeof json.message !== "string") return this.fatal(protocolError());
        this.finish(pending);
        pending.reject(new CommanderError(code.data, json.message.slice(0, 500), false));
        this.pump();
        return;
      }
      this.finish(pending);
      pending.reject(new CommanderError(shape.data.code, shape.data.message, false, shape.data.reason));
      this.pump();
      return;
    }
    this.fatal(protocolError());
  }

  private async answerSecret(pending: Pending): Promise<void> {
    let secret: Uint8Array | null = null;
    try {
      secret = pending.options.secret ? await pending.options.secret() : null;
    } catch (error) {
      secret = null;
      if (this.current === pending && !this.dead) {
        this.finish(pending);
        pending.reject(error);
        // The helper waits for a frame it will never get: it is stopped.
        this.fatal(error instanceof CommanderError ? error : helperCrashed());
      }
      return;
    }
    if (this.current !== pending || this.dead || !secret || secret.length === 0) {
      secret?.fill(0);
      if (this.current === pending && !this.dead) this.fatal(helperCrashed("No secret to send"));
      return;
    }
    try {
      const frame = encodeSecret(pending.req, secret);
      // The frame holds a copy of the secret: it is wiped once the stream is done with it, not before.
      this.proc?.stdin.write(frame, () => frame.fill(0));
      this.arm(pending);
    } catch {
      this.fatal(helperCrashed());
    } finally {
      secret.fill(0);
    }
  }

  /** Protocol breach, timeout, version mismatch: kill the helper, fail everything. */
  private fatal(error: CommanderError): void {
    if (this.dead) return;
    this.dead = error;
    this.stopWatchdog();
    this.helloWaiter?.reject(error);
    this.helloWaiter = null;
    this.failAll(error);
    this.proc?.kill("SIGKILL");
  }

  private onExit(): void {
    this.stopWatchdog();
    if (!this.dead) this.dead = helperCrashed();
    this.helloWaiter?.reject(this.dead);
    this.helloWaiter = null;
    this.failAll(this.dead);
  }

  private failAll(error: CommanderError): void {
    const waiting = [...(this.current ? [this.current] : []), ...this.queue];
    this.queue = [];
    for (const pending of waiting) {
      this.finish(pending);
      pending.reject(error);
    }
  }

  private async terminate(): Promise<void> {
    const proc = this.proc;
    if (!proc) return;
    proc.kill("SIGTERM");
    const grace = new Promise<"grace">((resolve) => setTimeout(() => resolve("grace"), this.options.killGraceMs ?? 2000));
    if ((await Promise.race([this.exited!.then(() => "exited" as const), grace])) === "grace") proc.kill("SIGKILL");
    await this.exited;
  }

  private startWatchdog(): void {
    const { rssLimitBytes, readRss, rssPollMs } = this.options;
    const pid = this.proc?.pid;
    if (!rssLimitBytes || !readRss || pid === undefined) return;
    this.watchdog = setInterval(() => {
      void readRss(pid).then((rss) => {
        if (rss !== null && rss > rssLimitBytes && !this.dead) {
          this.dead = helperCrashed("SMB helper exceeded its memory limit");
          this.stopWatchdog();
          this.failAll(this.dead);
          void this.terminate();
        }
      }).catch(() => undefined);
    }, rssPollMs ?? 1000);
    this.watchdog.unref?.();
  }

  private stopWatchdog(): void {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
  }
}
