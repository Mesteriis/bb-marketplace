import { z } from "zod";
import { ErrorCode, ErrorReason } from "../errors.ts";
import { FRAME_LIMITS } from "./frames.ts";

/**
 * Wire contract between the plugin and the archive helper (S14 spec §4).
 * The frame codec lives in ./frames.ts and is re-exported here unchanged.
 */

export const PROTOCOL_VERSION = 1;

export {
  FRAME_LIMITS, FrameDecoder, ProtocolError, SecretFrame, encodeControl, encodeData, encodeSecret,
  type Direction, type Frame,
} from "./frames.ts";

const base64 = z.string().min(1).max(8192).refine((value) => {
  try {
    return btoa(atob(value)) === value;
  } catch {
    return false;
  }
});
const decimal = z.string().regex(/^(0|[1-9]\d{0,20})$/);

export const HelloMessage = z.object({
  t: z.literal("hello"),
  protocol: z.number().int(),
  helper: z.string().min(1).max(32),
  zip: z.string().min(1).max(32),
  tar: z.string().min(1).max(32),
  rlimit_as: z.enum(["enforced", "not_enforced", "failed"]),
}).strict();
export type HelloMessage = z.infer<typeof HelloMessage>;

export const Limits = z.object({
  maxTotalBytes: z.number().int().positive(),
  maxEntries: z.number().int().positive(),
  maxRatio: z.number().int().positive(),
}).strict();

export const OpenExpect = z.object({ size: decimal, mtimeNs: decimal, dev: decimal, ino: decimal }).strict();

const Req = z.number().int().min(1).max(0xffffffff);

export const OpenRequest = z.object({
  t: z.literal("open"),
  req: Req,
  rootB64: base64,
  segmentsB64: z.array(base64).max(4096),
  format: z.enum(["auto", "zip", "tar"]),
  limits: Limits,
  expect: OpenExpect,
}).strict();
export type OpenRequest = z.infer<typeof OpenRequest>;

export const ListRequest = z.object({
  t: z.literal("list"), req: Req, prefix: z.string().max(8192),
  cursor: z.string().max(64).nullable(), limit: z.number().int().min(1).max(1000),
}).strict();
export const StatRequest = z.object({ t: z.literal("stat"), req: Req, nameB64: base64 }).strict();
export const ReadOpenRequest = z.object({ t: z.literal("read_open"), req: Req, id: z.number().int().min(0) }).strict();
export const ReadRequest = z.object({
  t: z.literal("read"), req: Req, stream: z.number().int().min(1), length: z.number().int().min(1).max(FRAME_LIMITS.dataMax),
}).strict();
export const ReadFinishRequest = z.object({ t: z.literal("read_finish"), req: Req, stream: z.number().int().min(1) }).strict();
export const ReadCloseRequest = z.object({ t: z.literal("read_close"), req: Req, stream: z.number().int().min(1) }).strict();
export const VerifyRequest = z.object({ t: z.literal("verify"), req: Req }).strict();
export const CancelRequest = z.object({ t: z.literal("cancel"), req: Req, target: Req }).strict();
export const CloseRequest = z.object({ t: z.literal("close"), req: Req }).strict();

export const Request = z.discriminatedUnion("t", [
  OpenRequest, ListRequest, StatRequest, ReadOpenRequest, ReadRequest, ReadFinishRequest, ReadCloseRequest,
  VerifyRequest, CancelRequest, CloseRequest,
]);
export type Request = z.infer<typeof Request>;

export const ErrResponse = z.object({
  t: z.literal("err"), req: Req, code: ErrorCode, reason: ErrorReason.optional(), message: z.string().max(500),
}).strict();
export const OkResponse = z.object({ t: z.literal("ok"), req: Req }).passthrough();
export const NeedPassword = z.object({ t: z.literal("need_password"), req: Req }).strict();
export const Response = z.union([OkResponse, ErrResponse, NeedPassword]);
export type Response = z.infer<typeof Response>;

export const ArchiveEntry = z.object({
  /** Null for a directory the helper made up (no such record in the archive). */
  id: z.number().int().min(0).nullable(),
  nameB64: z.string().max(8192),
  name: z.string().max(4096),
  nameLossy: z.boolean(),
  kind: z.enum(["file", "dir", "symlink", "hardlink", "special"]),
  size: decimal,
  csize: decimal,
  mtime: z.number().nullable(),
  mode: z.number().int().nullable(),
  encrypted: z.boolean(),
  linkB64: z.string().max(8192).optional(),
  synthetic: z.boolean().optional(),
  /** The helper's own refusal of this record (unsafe name, link, special file, ...). */
  refused: z.string().max(64).optional(),
}).strict();
export type ArchiveEntry = z.infer<typeof ArchiveEntry>;
