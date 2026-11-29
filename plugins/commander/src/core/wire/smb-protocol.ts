import { z } from "zod";

/**
 * The wire contract between the plugin and commander-smb-helper (S29). Frames are the archive helper's
 * (src/core/wire/archive-protocol.ts: control JSON, data, secret); only the control messages differ.
 * A name is {s: text} or {u: [UTF-16 code units]}: the units keep a lone surrogate that text cannot.
 */
export const SMB_PROTOCOL_VERSION = 1;

export const SmbHello = z.object({
  t: z.literal("hello"),
  protocol: z.number().int(),
  helper: z.string().min(1).max(32),
}).strict();
export type SmbHello = z.infer<typeof SmbHello>;

export const SmbSegment = z.union([
  z.object({ s: z.string().max(1024) }).strict(),
  z.object({ u: z.array(z.number().int().min(0).max(0xffff)).max(1024) }).strict(),
]);
export type SmbSegment = z.infer<typeof SmbSegment>;

const Decimal = z.string().regex(/^-?(0|[1-9]\d{0,24})$/);

export const SmbEntryInfo = z.object({
  kind: z.enum(["file", "dir", "symlink", "other"]),
  size: Decimal,
  mtimeNs: Decimal.nullable(),
  hidden: z.boolean(),
}).strict();
export type SmbEntryInfo = z.infer<typeof SmbEntryInfo>;

export const SmbListedEntry = SmbEntryInfo.extend({ name: SmbSegment }).strict();
export const SmbListReply = z.object({
  entries: z.array(SmbListedEntry).max(1000),
  cursor: z.string().max(8192).nullable(),
}).passthrough();

export const SmbStatReply = z.union([
  z.object({ found: z.literal(false) }).passthrough(),
  z.object({ found: z.literal(true), entry: SmbEntryInfo }).passthrough(),
]);
export const SmbReadReply = z.object({ before: SmbEntryInfo, after: SmbEntryInfo }).passthrough();
export const SmbOpenWriteReply = z.object({ wid: z.number().int().min(1) }).passthrough();
export const SmbCommitReply = z.object({ entry: SmbEntryInfo }).passthrough();

/** The wire form of a UTF-16 name as a path segment. A lone surrogate becomes WTF-8 bytes in {b} (what Entry.name carries). */
export const SMB_NAME_UNITS_MAX = 255;

/** `claim`: a file opened for read and delete on one handle; its content in hex when it is small (up to 4 KiB), else null. */
export const SmbClaimReply = z.object({ cid: z.number().int().min(1), size: Decimal, contentHex: z.string().regex(/^([0-9a-f]{2}){0,4096}$/).nullable() }).passthrough();
