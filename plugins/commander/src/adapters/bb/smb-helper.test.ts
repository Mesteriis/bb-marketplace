import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommanderError } from "../../core/errors.ts";
import { FrameDecoder, SecretFrame, encodeControl, encodeData, type Frame } from "../../core/wire/archive-protocol.ts";
import { SmbHelperClient, type SmbHelperProcess } from "./smb-helper.ts";

class FakeProcess extends EventEmitter implements SmbHelperProcess {
  // A pipe copies what is written; a PassThrough would hand the same buffer to the reader after the write callback wiped it.
  stdin = {
    write: (chunk: Uint8Array, callback?: () => void) => {
      const copy = Buffer.from(chunk);
      this.raw.push(copy);
      for (const frame of this.decoder.push(copy)) this.received.push(frame);
      callback?.();
      return true;
    },
    end: () => undefined,
  };
  stdout = new PassThrough();
  stderr = new PassThrough();
  pid = 4243;
  signals: string[] = [];
  received: Frame[] = [];
  raw: Buffer[] = [];
  private decoder = new FrameDecoder("from-adapter");
  kill(signal: NodeJS.Signals = "SIGTERM") {
    this.signals.push(signal);
    queueMicrotask(() => this.emit("exit", null, signal));
    return true;
  }
  say(...frames: Uint8Array[]) {
    for (const frame of frames) this.stdout.write(frame);
  }
  hello(over: Record<string, unknown> = {}) {
    this.say(encodeControl({ t: "hello", protocol: 1, helper: "0.1.0", ...over }));
  }
  async next<K extends Frame["kind"]>(kind: K): Promise<Extract<Frame, { kind: K }>> {
    for (let i = 0; i < 200; i++) {
      const found = this.received.find((f) => f.kind === kind);
      if (found) {
        this.received.splice(this.received.indexOf(found), 1);
        return found as Extract<Frame, { kind: K }>;
      }
      await new Promise((r) => setTimeout(r, 2));
    }
    throw new Error(`no ${kind} frame`);
  }
}

const OPTIONS = { binPath: "/x/commander-smb-helper", helperVersion: "0.1.0", platform: "darwin", arch: "arm64", handshakeTimeoutMs: 100, requestTimeoutMs: 100, killGraceMs: 10 } as const;

function setup(over: Partial<ConstructorParameters<typeof SmbHelperClient>[0]> = {}) {
  const proc = new FakeProcess();
  const spawn = vi.fn(() => proc);
  const client = new SmbHelperClient({ ...OPTIONS, spawn, integrity: () => ({ ok: true }), ...over });
  return { proc, spawn, client };
}

const reason = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CommanderError) return `${error.code}+${error.reason}`;
    throw error;
  }
  return "no error";
};

afterEach(() => vi.useRealTimers());

describe("starting the helper", () => {
  it("checks the checksum before every spawn: a failed check spawns nothing", async () => {
    const integrity = vi.fn(() => ({ ok: false as const, code: "helper_checksum_failed" as const, reason: "mismatch" as const }));
    const { client, spawn } = setup({ integrity });
    expect(await reason(client.start())).toBe("internal+helper_checksum_failed");
    expect(spawn).not.toHaveBeenCalled();
    expect(integrity).toHaveBeenCalledWith("/x/commander-smb-helper");
  });

  it("runs the check again for each new client (a restart)", async () => {
    const integrity = vi.fn(() => ({ ok: true as const }));
    for (let i = 0; i < 2; i++) {
      const { client, proc } = setup({ integrity });
      const started = client.start();
      proc.hello();
      await started;
      await client.close();
    }
    expect(integrity).toHaveBeenCalledTimes(2);
  });

  it("refuses other platforms without spawning or checking", async () => {
    const integrity = vi.fn(() => ({ ok: true as const }));
    const { client, spawn } = setup({ platform: "linux", integrity });
    expect(await reason(client.start())).toBe("unsupported+archives_unavailable");
    expect(spawn).not.toHaveBeenCalled();
    expect(integrity).not.toHaveBeenCalled();
  });

  it("a hello of another protocol or version is helper_version_mismatch and the helper is killed", async () => {
    for (const over of [{ protocol: 2 }, { helper: "9.9.9" }]) {
      const { client, proc } = setup();
      const started = client.start();
      proc.hello(over);
      expect(await reason(started)).toBe("internal+helper_version_mismatch");
      expect(proc.signals).toContain("SIGKILL");
    }
  });

  it("a first frame that is not a hello is protocol_error, and a silent helper times out", async () => {
    const wrong = setup({ handshakeTimeoutMs: 60_000 });
    const started = wrong.client.start();
    wrong.proc.say(encodeControl({ t: "ok", req: 1 }));
    expect(await reason(started)).toBe("internal+protocol_error");
    const silent = setup({ handshakeTimeoutMs: 20 });
    expect(await reason(silent.client.start())).toBe("internal+helper_crashed");
  });
});

describe("the secret", () => {
  async function started() {
    const made = setup({ requestTimeoutMs: 1000 });
    const start = made.client.start();
    made.proc.hello();
    await start;
    return made;
  }

  it("is sent as one secret frame when the helper asks for it, wiped afterwards, and never appears in a control frame", async () => {
    const { client, proc } = await started();
    const bytes = new TextEncoder().encode("s3cr3t-fixture");
    const copy = new Uint8Array(bytes);
    const pending = client.request({ t: "connect", host: "h" }, { secret: async () => bytes });
    const control = await proc.next("control");
    expect(control.json).toMatchObject({ t: "connect", req: 1 });
    expect(JSON.stringify(control.json)).not.toContain("s3cr3t");
    proc.say(encodeControl({ t: "need_secret", req: 1 }));
    const frame = await proc.next("secret");
    expect(frame).toBeInstanceOf(SecretFrame);
    expect(Array.from(frame.take())).toEqual(Array.from(copy));
    proc.say(encodeControl({ t: "ok", req: 1 }));
    await pending;
    expect(Array.from(bytes)).toEqual(new Array(bytes.length).fill(0));
    // The bytes of the secret reached stdin exactly once, in the secret frame.
    const wire = Buffer.concat(proc.raw).toString("latin1");
    expect(wire.split("s3cr3t-fixture").length - 1).toBe(1);
  });

  it("a need_secret for a request that is not a connect is a protocol breach: the helper is killed and no secret is sent", async () => {
    const { client, proc } = await started();
    const secret = vi.fn(async () => new Uint8Array([1]));
    const pending = client.request({ t: "stat", path: [] }, { secret });
    await proc.next("control");
    proc.say(encodeControl({ t: "need_secret", req: 1 }));
    expect(await reason(pending)).toBe("internal+protocol_error");
    expect(secret).not.toHaveBeenCalled();
    expect(proc.signals).toContain("SIGKILL");
  });

  it("a failing secret source fails the connect with its own error and stops the helper", async () => {
    const { client, proc } = await started();
    const pending = client.request({ t: "connect" }, { secret: async () => { throw new CommanderError("auth_failed", "no secret", true, "credential_unavailable"); } });
    await proc.next("control");
    proc.say(encodeControl({ t: "need_secret", req: 1 }));
    expect(await reason(pending)).toBe("auth_failed+credential_unavailable");
    expect(proc.signals).toContain("SIGKILL");
  });
});

describe("requests", () => {
  async function started(over = {}) {
    const made = setup({ requestTimeoutMs: 1000, ...over });
    const start = made.client.start();
    made.proc.hello();
    await start;
    return made;
  }

  it("answers with the json and the data frames of the same request, in order", async () => {
    const { client, proc } = await started();
    const pending = client.request({ t: "read", path: [], offset: "0", length: 4 });
    await proc.next("control");
    proc.say(encodeData(1, Uint8Array.of(1, 2)), encodeData(1, Uint8Array.of(3)), encodeControl({ t: "ok", req: 1, before: {} }));
    const result = await pending;
    expect(result.data.map((piece) => Array.from(piece))).toEqual([[1, 2], [3]]);
  });

  it("a helper error keeps its code and reason; a code outside the closed sets keeps the code and the text", async () => {
    const { client, proc } = await started();
    const first = client.request({ t: "stat", path: [] });
    await proc.next("control");
    proc.say(encodeControl({ t: "err", req: 1, code: "not_found", message: "Not found" }));
    expect(await reason(first)).toBe("not_found+undefined");
    const second = client.request({ t: "stat", path: [] });
    await proc.next("control");
    proc.say(encodeControl({ t: "err", req: 2, code: "unsupported", reason: "smb1", message: "The server does not support SMB 3" }));
    expect(await reason(second)).toBe("unsupported+smb1");
  });

  it("an abort sends a cancel for that request and the helper's answer to it is expected", async () => {
    const { client, proc } = await started();
    const stop = new AbortController();
    const pending = client.request({ t: "list", path: [] }, { signal: stop.signal });
    await proc.next("control");
    stop.abort();
    const cancel = await proc.next("control");
    expect(cancel.json).toMatchObject({ t: "cancel", target: 1 });
    proc.say(encodeControl({ t: "ok", req: cancel.json.req as number }), encodeControl({ t: "err", req: 1, code: "cancelled", message: "Cancelled" }));
    expect(await reason(pending)).toBe("cancelled+undefined");
    // The client lives on: the next request goes out.
    const next = client.request({ t: "stat", path: [] });
    expect((await proc.next("control")).json).toMatchObject({ t: "stat", req: 3 });
    proc.say(encodeControl({ t: "ok", req: 3 }));
    await next;
  });

  it("data beyond what a read asked for, and data for a request that is not a read, are protocol breaches", async () => {
    const over = await started();
    const read = over.client.request({ t: "read", path: [], offset: "0", length: 4 });
    await over.proc.next("control");
    over.proc.say(encodeData(1, Uint8Array.of(1, 2, 3)), encodeData(1, Uint8Array.of(4, 5)));
    expect(await reason(read)).toBe("internal+protocol_error");
    const other = await started();
    const stat = other.client.request({ t: "stat", path: [] });
    await other.proc.next("control");
    other.proc.say(encodeData(1, Uint8Array.of(1)));
    expect(await reason(stat)).toBe("internal+protocol_error");
    const exact = await started();
    const fine = exact.client.request({ t: "read", path: [], offset: "0", length: 3 });
    await exact.proc.next("control");
    exact.proc.say(encodeData(1, Uint8Array.of(1, 2)), encodeData(1, Uint8Array.of(3)), encodeControl({ t: "ok", req: 1 }));
    expect((await fine).data).toHaveLength(2);
  });

  it("an empty data frame is a protocol breach for any request, and a read takes no more frames than its size can need", async () => {
    for (const body of [{ t: "stat", path: [] }, { t: "read", path: [], offset: "0", length: 10 }]) {
      const { client, proc } = await started();
      const pending = client.request(body);
      await proc.next("control");
      proc.say(encodeData(1, new Uint8Array(0)));
      expect(await reason(pending)).toBe("internal+protocol_error");
    }
    const { client, proc } = await started();
    const pending = client.request({ t: "read", path: [], offset: "0", length: 3 });
    await proc.next("control");
    proc.say(encodeData(1, Uint8Array.of(1)), encodeData(1, Uint8Array.of(2)), encodeData(1, Uint8Array.of(3)));
    expect(await reason(pending)).toBe("internal+protocol_error");
  });

  it("frames that keep arriving do not extend the request's own time limit", async () => {
    const { client, proc } = await started({ requestTimeoutMs: 1000, requestDeadlineMs: 60 });
    const pending = client.request({ t: "read", path: [], offset: "0", length: 40 * 1024 * 1024 });
    await proc.next("control");
    const drip = setInterval(() => proc.say(encodeData(1, Uint8Array.of(1))), 10);
    try {
      expect(await reason(pending)).toBe("internal+helper_crashed");
    } finally { clearInterval(drip); }
    expect(proc.signals).toContain("SIGKILL");
  });

  it("the helper may ask for the secret once per connect: a second need_secret is a protocol breach", async () => {
    const { client, proc } = await started();
    const secret = vi.fn(async () => new TextEncoder().encode("pw"));
    const pending = client.request({ t: "connect" }, { secret });
    await proc.next("control");
    proc.say(encodeControl({ t: "need_secret", req: 1 }));
    await proc.next("secret");
    proc.say(encodeControl({ t: "need_secret", req: 1 }));
    expect(await reason(pending)).toBe("internal+protocol_error");
    expect(secret).toHaveBeenCalledTimes(1);
  });

  it("a data frame for another request is a protocol breach", async () => {
    const { client, proc } = await started();
    const pending = client.request({ t: "read", length: 4 });
    await proc.next("control");
    proc.say(encodeData(7, Uint8Array.of(1)));
    expect(await reason(pending)).toBe("internal+protocol_error");
  });

  it("a helper that exits mid-request is helper_crashed for it and for every later request", async () => {
    const { client, proc } = await started();
    const pending = client.request({ t: "stat", path: [] });
    await proc.next("control");
    proc.emit("exit", 1, null);
    expect(await reason(pending)).toBe("internal+helper_crashed");
    expect(await reason(client.request({ t: "stat" }))).toBe("internal+helper_crashed");
    expect(client.alive).toBe(false);
  });

  it("a request the helper never answers fails with helper_crashed and the helper is killed", async () => {
    const { client, proc } = await started({ requestTimeoutMs: 20 });
    expect(await reason(client.request({ t: "stat", path: [] }))).toBe("internal+helper_crashed");
    expect(proc.signals).toContain("SIGKILL");
  });

  it("the memory watchdog stops a helper over its limit", async () => {
    const readRss = vi.fn(async () => 600 * 1024 * 1024);
    const { client, proc } = await started({ rssLimitBytes: 512 * 1024 * 1024, readRss, rssPollMs: 5 });
    const pending = client.request({ t: "list", path: [] });
    await proc.next("control");
    expect(await reason(pending)).toBe("internal+helper_crashed");
    expect(proc.signals).toContain("SIGTERM");
    expect(readRss).toHaveBeenCalledWith(4243);
  });
});
