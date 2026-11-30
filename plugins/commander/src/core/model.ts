import { z } from "zod";
import { CAPABILITY_NAMES, CommanderErrorShape, ErrorCode, ErrorReason, reasonAllowed } from "./errors.ts";
import { NameSegment, ResourcePath, canonicalBase64, isAncestorOrSelf } from "./path.ts";
import { ExtensionProtocol } from "./protocol-kind.ts";
import { Size, toBig } from "./size.ts";

export const ProviderKind = z.enum(["local", "sftp", "archive", "s3", "webdav", "smb", "ftp"]);
export type ProviderKind = z.infer<typeof ProviderKind>;
export const EndpointId = z.string().regex(/^(host:[A-Za-z0-9_-]{1,64}|[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/);
export type EndpointId = z.infer<typeof EndpointId>;
export const Endpoint = z.object({
  id: EndpointId,
  provider: ProviderKind.or(ExtensionProtocol),
  label: z.string().max(200),
  machine: z.string().max(200),            // на какой машине лежат файлы (имя BB-хоста или host:port SFTP)
  hostId: z.string().nullable(),           // BB host для local, null для sftp
  readOnly: z.boolean(),
  caseSensitive: z.boolean(),
}).strict();
export type Endpoint = z.infer<typeof Endpoint>;

export const ResourceRef = z.object({ endpoint: EndpointId, path: ResourcePath }).strict();
export type ResourceRef = z.infer<typeof ResourceRef>;

export const EntryKind = z.enum(["file", "dir", "symlink", "other"]);
export type EntryKind = z.infer<typeof EntryKind>;
export const TimePrecision = z.enum(["ns", "us", "ms", "s", "min", "unknown"]);
export type TimePrecision = z.infer<typeof TimePrecision>;
const MtimeNs = z.string().regex(/^(0|-?[1-9]\d{0,21})$/).nullable();

const LinkTarget = z.union([
  z.object({ t: z.string().max(4096).refine((target) => target.isWellFormed()) }).strict(),
  z.object({ b: canonicalBase64(5464) }).strict(),
]);

export const Entry = z.object({
  name: NameSegment,
  kind: EntryKind,
  size: Size,
  mtimeNs: MtimeNs,
  mtimePrecision: TimePrecision,
  mode: z.number().int().min(0).max(0o177777).nullable(),
  linkTarget: LinkTarget.nullable(),           // Stored as read, including relative targets.
  hidden: z.boolean(),
  /** Provider version of the entry (an ETag): the proof of identity when the time is too coarse. */
  version: z.string().min(1).max(1024).optional(),
  // S14b: an archive entry whose content needs a password. Absent everywhere else.
  encrypted: z.boolean().optional(),
}).strict();
export type Entry = z.infer<typeof Entry>;

/**
 * What an endpoint can do. A provider declares a capability only if it gives it atomically or with a documented
 * check window. `atomicReplace` may also be "learned while working" (FileProvider.capabilitiesPending): such a
 * provider guarantees that a replacement is either atomic or refused with unsupported/capability_atomicReplace
 * before the target is touched, with no fallback to a non-atomic replacement. A network profile starts as "no"
 * until the owner's profile_test (ADR 0003), never as "learned".
 */
export const Capability = z.enum(CAPABILITY_NAMES);
export type Capability = z.infer<typeof Capability>;

export const Fingerprint = z.object({
  size: Size,
  mtimeNs: MtimeNs,
  sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  version: z.string().min(1).max(1024).optional(),
}).strict();
export type Fingerprint = z.infer<typeof Fingerprint>;

/** The version of a listed entry: size, mtime and, when the provider has one, its version (ETag). */
export function entryFingerprint(entry: Pick<Entry, "size" | "mtimeNs" | "version">): Fingerprint {
  return entry.version === undefined
    ? { size: entry.size, mtimeNs: entry.mtimeNs }
    : { size: entry.size, mtimeNs: entry.mtimeNs, version: entry.version };
}

export const Permission = z.enum(["observe", "read", "write", "delete", "exec", "admin"]);
export type Permission = z.infer<typeof Permission>;

export const Initiator = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("owner") }).strict(),
  z.object({ kind: z.literal("agent"), threadId: z.string().min(1).max(64) }).strict(),
]);
export type Initiator = z.infer<typeof Initiator>;

export const OperationKind = z.enum(["copy", "move", "rename", "mkdir", "delete", "pack"]);
export type OperationKind = z.infer<typeof OperationKind>;
export const ConflictPolicy = z.enum(["ask", "overwrite", "skip", "rename", "overwriteIfNewer"]);
export type ConflictPolicy = z.infer<typeof ConflictPolicy>;
export const Route = z.enum(["same-endpoint", "relay-server"]);
export type Route = z.infer<typeof Route>;
export const Verify = z.enum(["size", "sha256"]);
export type Verify = z.infer<typeof Verify>;

/** The target's state at plan time: "absent", or its fingerprint when it exists. */
export const ExpectedTarget = z.union([Fingerprint, z.literal("absent")]);
export type ExpectedTarget = z.infer<typeof ExpectedTarget>;

export const PlanItem = z.object({
  source: ResourceRef.nullable(),          // null для mkdir
  target: ResourceRef.nullable(),          // null для delete
  kind: EntryKind,
  fingerprint: Fingerprint.nullable(),     // источника на момент плана; null для mkdir
  expectTarget: ExpectedTarget.nullable(), // цели на момент плана; null ровно когда нет цели
  requireAbsent: ResourceRef.optional(),   // отсутствующий путь на противоположной стороне sync-delete
}).strict().superRefine((item, ctx) => {
  if ((item.target === null) !== (item.expectTarget === null)) {
    ctx.addIssue({ code: "custom", path: ["expectTarget"], message: "expectTarget is set exactly when there is a target" });
  }
});
export type PlanItem = z.infer<typeof PlanItem>;

// The plain shape. Refinements are added below; zod 4 forbids .omit() on a refined object.
const OperationPlanBase = z.object({
  id: z.string().uuid(),
  syncId: z.string().uuid().optional(),
  kind: OperationKind,
  createdAt: z.string().datetime(),
  initiator: Initiator,
  sourceEndpoint: EndpointId.nullable(),
  targetEndpoint: EndpointId.nullable(),
  targetDir: ResourceRef.nullable(),       // каталог назначения для copy, move, mkdir; иначе null
  items: z.array(PlanItem).min(1).max(100_000),
  conflictPolicy: ConflictPolicy,
  route: Route,
  verify: Verify,
  totalBytes: Size,
  digest: z.string().regex(/^[0-9a-f]{64}$/),   // SHA-256 канонического JSON плана без digest
}).strict();

export const OperationPlan = OperationPlanBase.superRefine((plan, ctx) => {
  if (plan.kind !== "delete" || !plan.syncId) {
    plan.items.forEach((item, index) => {
      if (item.requireAbsent) ctx.addIssue({
        code: "custom", path: ["items", index, "requireAbsent"],
        message: "An absence condition requires a synchronization deletion plan",
      });
    });
  }
  // targetDir is the destination of copy, move and mkdir; delete and rename have none.
  const needsTargetDir = plan.kind === "mkdir" || plan.kind === "copy" || plan.kind === "move" || plan.kind === "pack";
  if (needsTargetDir !== (plan.targetDir !== null)) {
    ctx.addIssue({
      code: "custom",
      path: ["targetDir"],
      message: needsTargetDir
        ? "targetDir is required for mkdir, copy, move and pack"
        : "targetDir must be null for delete and rename",
    });
    return;
  }
  const targetDir = plan.targetDir;
  if (targetDir === null) return;
  if (targetDir.endpoint !== plan.targetEndpoint) {
    ctx.addIssue({ code: "custom", path: ["targetDir", "endpoint"], message: "targetDir must be on targetEndpoint" });
  }
  // copy, move and mkdir write every item to a path strictly inside targetDir. Exact
  // comparison: the planner builds each target as targetDir + name, so no case folding applies.
  plan.items.forEach((item, index) => {
    if (!needsTargetDir) return;
    if (item.target === null || item.expectTarget === null) {
      ctx.addIssue({ code: "custom", path: ["items", index, "target"], message: "copy, move and mkdir items need a target and an expectTarget" });
      return;
    }
    if (item.target.endpoint !== targetDir.endpoint) {
      ctx.addIssue({ code: "custom", path: ["items", index, "target", "endpoint"], message: "A target must be on targetDir's endpoint" });
    }
    const strictlyInside = item.target.path.segments.length > targetDir.path.segments.length
      && isAncestorOrSelf(targetDir.path, item.target.path, true);
    if (!strictlyInside) {
      ctx.addIssue({ code: "custom", path: ["items", index, "target"], message: "A target must lie strictly inside targetDir" });
    }
  });
});
export type OperationPlan = z.infer<typeof OperationPlan>;

export const JobState = z.enum([
  "pending", "running", "awaiting_decision", "completed", "failed",
  "cancel_requested", "cancelled", "interrupted", "unknown",
]);
export type JobState = z.infer<typeof JobState>;

export const ConflictReason = z.enum(["exists", "source_changed", "target_changed", "type_mismatch"]);
export type ConflictReason = z.infer<typeof ConflictReason>;
export const ConflictAction = z.enum(["overwrite", "skip", "rename", "cancel"]);
export type ConflictAction = z.infer<typeof ConflictAction>;

export const Conflict = z.object({
  id: z.string().uuid(),
  jobId: z.string().uuid(),
  itemIndex: z.number().int().min(0),
  reason: ConflictReason,
  source: Fingerprint.nullable(),
  target: Fingerprint.nullable(),
  allowedResolutions: z.array(ConflictAction).optional(),
  /** Why the target is in conflict when "target_changed" is not the whole truth: its version could not be confirmed, nothing is known to have changed. */
  detail: z.literal("version_unproven").optional(),
}).strict();
export type Conflict = z.infer<typeof Conflict>;

export const ConflictDecision = z.object({
  conflictId: z.string().uuid(),
  action: ConflictAction,
  applyTo: z.enum(["this", "remaining_same_reason"]),
}).strict();
export type ConflictDecision = z.infer<typeof ConflictDecision>;

export const JobProgress = z.object({
  itemsDone: z.number().int().min(0),
  itemsTotal: z.number().int().min(0),
  bytesDone: Size,
  bytesTotal: Size,
}).strict();
export type JobProgress = z.infer<typeof JobProgress>;

export const ItemOutcome = z.enum(["pending", "done", "skipped", "failed", "unknown"]);
export type ItemOutcome = z.infer<typeof ItemOutcome>;

export const OperationJob = z.object({
  id: z.string().uuid(),
  plan: OperationPlan,
  state: JobState,
  progress: JobProgress,
  currentItem: z.number().int().min(0).nullable(),
  pendingConflict: Conflict.nullable(),
  awaitsOwner: z.boolean(),               // план агента вне гранта или с удалением: ждёт plan_approve (S7)
  // code and reason of a failed item travel as literals (S14: unsupported/link_not_supported), next to the message.
  items: z.array(z.object({
    outcome: ItemOutcome, error: z.string().max(500).nullable(), code: ErrorCode.optional(), reason: ErrorReason.optional(),
  }).strict().refine((item) => item.reason === undefined || (item.code !== undefined && reasonAllowed(item.code, item.reason)),
    { message: "reason is not allowed for this code" })),
  error: CommanderErrorShape.nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).strict().superRefine((job, ctx) => {
  if (job.items.length !== job.plan.items.length) {
    ctx.addIssue({ code: "custom", path: ["items"], message: "Expected one outcome per plan item" });
  }
  const { itemsDone, itemsTotal, bytesDone, bytesTotal } = job.progress;
  if (itemsDone > itemsTotal) {
    ctx.addIssue({ code: "custom", path: ["progress", "itemsDone"], message: "Items done exceeds total" });
  }
  // Zod refinements can run even when a regex check has already reported an issue.
  if (Size.safeParse(bytesDone).success && Size.safeParse(bytesTotal).success
      && toBig(bytesDone) > toBig(bytesTotal)) {
    ctx.addIssue({ code: "custom", path: ["progress", "bytesDone"], message: "Bytes done exceeds total" });
  }
  if (job.awaitsOwner && job.state !== "pending") {
    ctx.addIssue({ code: "custom", path: ["awaitsOwner"], message: "Owner approval requires a pending job" });
  }
  if (job.pendingConflict !== null && job.state !== "awaiting_decision" && job.state !== "interrupted") {
    ctx.addIssue({ code: "custom", path: ["pendingConflict"], message: "A pending conflict requires an awaiting-decision or interrupted job" });
  }
  if (job.currentItem !== null && job.currentItem >= job.items.length) {
    ctx.addIssue({ code: "custom", path: ["currentItem"], message: "Current item is outside the job" });
  }
});
export type OperationJob = z.infer<typeof OperationJob>;

const UnsignedPlan = OperationPlanBase.omit({ digest: true }).strip();

export async function planDigest(plan: Omit<OperationPlan, "digest">): Promise<string> {
  const unsigned = UnsignedPlan.parse(plan);
  const canonical = JSON.stringify(unsigned, (_key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]));
  });

  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
