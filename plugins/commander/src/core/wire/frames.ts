/**
 * Length-prefixed frames shared by Commander's stdio helpers (archive, SMB) and, from stage 3, extensions.
 * Frame: [u32 LE body length][body]; body[0] = kind. 0x01 control JSON, 0x02 data
 * (u32 LE reqId + bytes), 0x03 secret (u32 LE reqId + UTF-8, adapter -> helper only).
 */

export const FRAME_LIMITS = {
  controlMax: 1024 * 1024,
  dataMax: 4 * 1024 * 1024,
  secretMax: 1024,
} as const;

const KIND_CONTROL = 0x01;
const KIND_DATA = 0x02;
const KIND_SECRET = 0x03;

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolError";
  }
}

function frame(kind: number, head: Uint8Array, payload: Uint8Array): Uint8Array {
  const body = head.length + payload.length + 1;
  const out = new Uint8Array(4 + body);
  new DataView(out.buffer).setUint32(0, body, true);
  out[4] = kind;
  out.set(head, 5);
  out.set(payload, 5 + head.length);
  return out;
}

function reqIdBytes(reqId: number): Uint8Array {
  if (!Number.isInteger(reqId) || reqId < 1 || reqId > 0xffffffff) throw new ProtocolError("Invalid request id");
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, reqId, true);
  return out;
}

export function encodeControl(message: Record<string, unknown>): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(message));
  if (json.length + 1 > FRAME_LIMITS.controlMax) throw new ProtocolError("Control frame is too large");
  return frame(KIND_CONTROL, new Uint8Array(0), json);
}

export function encodeData(reqId: number, bytes: Uint8Array): Uint8Array {
  if (bytes.length > FRAME_LIMITS.dataMax) throw new ProtocolError("Data frame is too large");
  return frame(KIND_DATA, reqIdBytes(reqId), bytes);
}

export function encodeSecret(reqId: number, bytes: Uint8Array): Uint8Array {
  if (bytes.length < 1 || bytes.length > FRAME_LIMITS.secretMax) throw new ProtocolError("Invalid secret length");
  return frame(KIND_SECRET, reqIdBytes(reqId), bytes);
}

/** A secret frame never prints its payload, in any serialisation. */
export class SecretFrame {
  readonly kind = "secret" as const;
  constructor(readonly reqId: number, private readonly payload: Uint8Array) {}
  get length(): number {
    return this.payload.length;
  }
  /** The only way to reach the bytes; callers must clear them after use. */
  take(): Uint8Array {
    return this.payload;
  }
  toJSON() {
    return { kind: this.kind, reqId: this.reqId, length: this.length };
  }
  toString(): string {
    return `SecretFrame(${this.length} bytes)`;
  }
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return this.toString();
  }
}

export type Frame =
  | { kind: "control"; json: Record<string, unknown> }
  | { kind: "data"; reqId: number; bytes: Uint8Array }
  | SecretFrame;

export type Direction = "from-helper" | "from-adapter";

/** Incremental decoder. After the first violation it fails for good. */
export class FrameDecoder {
  /** Received pieces not yet decoded; joined only when a header or a whole frame needs contiguous bytes. */
  private pieces: Uint8Array[] = [];
  private size = 0;
  private failed: ProtocolError | null = null;
  constructor(private readonly direction: Direction) {}

  private fail(message: string): never {
    this.failed = new ProtocolError(message);
    this.pieces = [];
    this.size = 0;
    throw this.failed;
  }

  /** The first piece, joined with the rest first when it holds fewer than `min` bytes. */
  private head(min: number): Uint8Array {
    if ((this.pieces[0]?.length ?? 0) >= min || this.pieces.length < 2) return this.pieces[0] ?? new Uint8Array(0);
    const joined = new Uint8Array(this.size);
    let at = 0;
    for (const piece of this.pieces) {
      joined.set(piece, at);
      at += piece.length;
    }
    this.pieces = [joined];
    return joined;
  }

  push(chunk: Uint8Array): Frame[] {
    if (this.failed) throw this.failed;
    if (chunk.length > 0) {
      this.pieces.push(chunk);
      this.size += chunk.length;
    }
    const frames: Frame[] = [];
    while (this.size >= 4) {
      const first = this.head(Math.min(this.size, 5));
      const view = new DataView(first.buffer, first.byteOffset, first.byteLength);
      const length = view.getUint32(0, true);
      if (length === 0) this.fail("Empty frame");
      // The length is judged before anything is allocated for the body.
      if (length > FRAME_LIMITS.dataMax + 5 && length > FRAME_LIMITS.controlMax) this.fail("Frame is too large");
      if (this.size < 4 + length) {
        // Early rejection of an oversized control or data frame once the kind byte is known.
        if (this.size >= 5) this.checkEnvelope(first[4] as number, length);
        break;
      }
      const buffer = this.head(4 + length);
      const body = buffer.subarray(4, 4 + length);
      frames.push(this.decodeBody(body));
      const rest = buffer.subarray(4 + length);
      this.pieces = rest.length > 0 ? [rest] : [];
      this.size = rest.length;
    }
    return frames;
  }

  private checkEnvelope(kind: number, length: number): void {
    if (kind === KIND_CONTROL) {
      if (length < 2 || length > FRAME_LIMITS.controlMax) this.fail("Control frame length out of range");
    } else if (kind === KIND_DATA) {
      if (length < 5 || length > FRAME_LIMITS.dataMax + 5) this.fail("Data frame length out of range");
    } else if (kind === KIND_SECRET) {
      if (this.direction === "from-helper") this.fail("Secret frame from the helper");
      if (length < 6 || length > FRAME_LIMITS.secretMax + 5) this.fail("Secret frame length out of range");
    } else this.fail("Unknown frame kind");
  }

  private decodeBody(body: Uint8Array): Frame {
    const kind = body[0] as number;
    this.checkEnvelope(kind, body.length);
    if (kind === KIND_CONTROL) {
      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body.subarray(1)));
      } catch {
        this.fail("Control frame is not valid UTF-8 JSON");
      }
      if (typeof value !== "object" || value === null || Array.isArray(value)) this.fail("Control frame is not an object");
      return { kind: "control", json: value as Record<string, unknown> };
    }
    const reqId = new DataView(body.buffer, body.byteOffset + 1, 4).getUint32(0, true);
    const payload = body.slice(5);
    if (kind === KIND_DATA) return { kind: "data", reqId, bytes: payload };
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(payload);
    } catch {
      this.fail("Secret frame is not valid UTF-8");
    }
    return new SecretFrame(reqId, payload);
  }
}
