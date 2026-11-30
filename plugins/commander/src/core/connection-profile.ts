import { z } from "zod";
import { PublicProfileFields, SecretProfileFields } from "./extension/profile-schema.ts";
import { BuiltinNetworkProtocol, ExtensionProtocol, NETWORK_KIND_PATTERN, type NetworkProtocol } from "./protocol-kind.ts";
import { CapabilityMatrix } from "./capability-matrix.ts";

/**
 * Connection profiles of the network providers (stage 2b, ADR 0003). A profile is the address and the
 * owner's decisions about one server. It never holds a secret: the secret lives in Credential Vault under
 * `secretRef`. Everything here is pure; storage, Vault and the network are adapters.
 */

export { NetworkProtocol } from "./protocol-kind.ts";

export interface ProtocolKinds {
  has(kind: string): boolean;
}

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const REF_PATTERN = new RegExp(`^cmdr:v1:(${NETWORK_KIND_PATTERN}):(${UUID}):([0-9a-f]{32})$`);

/** `cmdr:v1:<protocol>:<profileUuid>:<generation>`; a new generation is issued per secret and per target. */
export function secretRefFor(protocol: NetworkProtocol, profileId: string, generation: string, kinds?: ProtocolKinds): string {
  const ref = `cmdr:v1:${protocol}:${profileId}:${generation}`;
  if (!parseSecretRef(ref, kinds)) throw new Error("Invalid profile secret reference");
  return ref;
}
export function parseSecretRef(ref: string, kinds?: ProtocolKinds): { protocol: NetworkProtocol; profileId: string; generation: string } | null {
  const match = REF_PATTERN.exec(ref);
  return match && (BuiltinNetworkProtocol.safeParse(match[1]).success || ExtensionProtocol.safeParse(match[1]).success)
    && (!kinds || kinds.has(match[1])) ? { protocol: match[1], profileId: match[2], generation: match[3] } : null;
}
const SecretRef = z.string().max(200).regex(REF_PATTERN);

/** The exact name of a probe object in the profile's root; the owner confirms this path before the probe. */
export const ProbeKey = z.string().regex(/^\.commander-probe-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.part)?$/);

export const TlsPin = z.strictObject({ sha256: hex64, certPem: z.string().min(1).max(16_384) });
export type TlsPin = z.infer<typeof TlsPin>;

/**
 * The owner's probe of a server (`profile_test`): what was confirmed, with the target digest, the `Server`
 * header and the ETag seen. It is valid while those still match (ADR 0003 §3.1).
 */
export const ProbeResult = z.strictObject({
  at: z.iso.datetime(),
  target: hex64,
  server: z.string().max(200).nullable(),
  etag: z.string().max(200).nullable(),
  atomicCreate: z.boolean(),
  atomicReplace: z.boolean(),
  /** DELETE with If-Match was refused on a stale version and done on a fresh one (S27; absent in results stored before). */
  atomicDelete: z.boolean().optional(),
  /** The server kept the time of a copy (the probe wrote one and read it back); absent in results stored before, read as false. */
  keepsTime: z.boolean().optional(),
  versioning: z.boolean().nullable(),
  extensionCapabilities: z.partialRecord(z.enum(["list", "stat", "read", "seek", "probe"]), z.enum(["yes", "no", "runtime"])).optional(),
  extensionVersion: z.string().optional(),
});
export type ProbeResult = z.infer<typeof ProbeResult>;

const host = z.string().min(1).max(255)
  .regex(/^(?:[A-Za-z0-9](?:[A-Za-z0-9._-]{0,253}[A-Za-z0-9])?|\[[0-9A-Fa-f:.]{2,45}\])$/);
const profileName = z.string().trim().min(1).max(120).refine((value) => !/\p{Cc}/u.test(value));
const common = {
  name: profileName,
  host,
  port: z.int().min(1).max(65_535),
  username: z.string().min(1).max(256).refine((value) => !/\p{Cc}/u.test(value)),
};
const s3Fields = {
  protocol: z.literal("s3"),
  bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
  region: z.string().regex(/^[a-z0-9-]{1,64}$/),
  tls: z.literal("required"),
  tlsPin: TlsPin.nullable(),
  checkWindowConsent: z.boolean(),
};
const rootPath = z.string().min(1).max(1024).startsWith("/").refine((value) => !/[\p{Cc}]/u.test(value) && !value.split("/").includes(".."));
const webdavFields = {
  protocol: z.literal("webdav"),
  root: rootPath,
  tls: z.literal("required"),
  tlsPin: TlsPin.nullable(),
  // New with S28: a profile stored before it existed has no such field and reads as "no consent".
  checkWindowConsent: z.boolean().default(false),
};
const smbFields = {
  protocol: z.literal("smb"),
  domain: z.string().min(1).max(255).nullable(),
  share: z.string().min(1).max(80).regex(/^[^\\/:*?"<>|\p{Cc}]+$/u),
  signing: z.literal("required"),
  encryption: z.enum(["required", "preferred"]),
  encryptionConsent: z.boolean(),
  /**
   * SMB has no conditional rename: a replacement that checks the target's version does it with a stat just before the
   * rename (a check window). Declared only with this flag of the owner; without it `atomicReplace` is not declared.
   */
  checkWindowConsent: z.boolean().default(false),
};
const ftpFields = {
  protocol: z.literal("ftp"),
  // The approved design (stage-2b/form-ftp) has a root for FTP; the plan's field list does not. Additive.
  root: rootPath,
  tls: z.enum(["explicit", "implicit", "none"]),
  tlsPin: TlsPin.nullable(),
  plaintextConsent: z.boolean(),
  checkWindowConsent: z.boolean(),
};

type RuleSubject = { protocol: NetworkProtocol; tls?: string; tlsPin?: TlsPin | null; plaintextConsent?: boolean; encryption?: string; encryptionConsent?: boolean };
/** Cross-field rules shared by drafts and stored profiles. */
function rules(profile: RuleSubject, ctx: z.RefinementCtx) {
  if ((profile.protocol === "ftp" || ExtensionProtocol.safeParse(profile.protocol).success) && profile.tls === "none") {
    if (profile.plaintextConsent !== true) ctx.addIssue({ code: "custom", path: ["plaintextConsent"], message: "FTP without TLS needs the owner's plaintextConsent" });
    if (profile.tlsPin) ctx.addIssue({ code: "custom", path: ["tlsPin"], message: "A TLS pin needs TLS" });
  }
  if (profile.protocol === "smb" && profile.encryption === "preferred" && profile.encryptionConsent !== true) {
    ctx.addIssue({ code: "custom", path: ["encryptionConsent"], message: "SMB encryption \"preferred\" needs the owner's encryptionConsent" });
  }
}

const extensionFields = {
  protocol: ExtensionProtocol,
  config: PublicProfileFields,
};

const extensionNetworkFields = {
  ...extensionFields,
  address: z.literal("network").optional(),
  tls: z.enum(["required", "none"]),
  tlsPin: TlsPin.nullable(),
  plaintextConsent: z.boolean(),
};

function profileVariants<M extends z.ZodRawShape>(meta: M) {
  return z.union([
    z.discriminatedUnion("protocol", variants(meta)),
    z.strictObject({ ...meta, ...common, ...extensionNetworkFields }).superRefine((profile, ctx) => rules(profile as unknown as RuleSubject, ctx)),
    z.strictObject({ ...meta, ...extensionFields, address: z.literal("none"), name: profileName }),
  ]);
}

function variants<M extends z.ZodRawShape>(meta: M) {
  return [
    z.strictObject({ ...meta, ...common, ...s3Fields }).superRefine((profile, ctx) => rules(profile as unknown as RuleSubject, ctx)),
    z.strictObject({ ...meta, ...common, ...webdavFields }).superRefine((profile, ctx) => rules(profile as unknown as RuleSubject, ctx)),
    z.strictObject({ ...meta, ...common, ...smbFields }).superRefine((profile, ctx) => rules(profile as unknown as RuleSubject, ctx)),
    z.strictObject({ ...meta, ...common, ...ftpFields }).superRefine((profile, ctx) => rules(profile as unknown as RuleSubject, ctx)),
  ] as const;
}

/** What the owner enters. No id, no secret, no reference, no probe: those are Commander's. */
export const ProfileDraft = profileVariants({});
export type ProfileDraft = z.infer<typeof ProfileDraft>;

const stored = {
  id: z.uuid(),
  secretRef: SecretRef.nullable(),
  target: hex64,
  createdAt: z.iso.datetime(),
  probe: ProbeResult.nullable(),
  extensionId: z.string().optional(),
};
export const ConnectionProfile = profileVariants(stored).superRefine((profile, ctx) => {
  if (("config" in profile) !== (profile.extensionId !== undefined)) {
    ctx.addIssue({ code: "custom", path: ["extensionId"], message: "An extension profile must identify its owning extension" });
  }
  if (profile.secretRef === null) return;
  const parts = parseSecretRef(profile.secretRef);
  if (!parts || parts.protocol !== profile.protocol || parts.profileId !== profile.id) {
    ctx.addIssue({ code: "custom", path: ["secretRef"], message: "secretRef does not belong to this profile" });
  }
});
export type ConnectionProfile = z.infer<typeof ConnectionProfile>;

const WriteState = z.enum(["unverified", "atomic", "unconfirmed", "window", "stale"]);
const WriteAccessView = z.strictObject({ state: WriteState, write: z.boolean(), window: z.boolean(), atomicReplace: z.boolean(), conditionalDelete: z.boolean().optional(), keepsTime: z.boolean().optional() });
export const ProfileWarning = z.enum([
  "ftp_plaintext", "smb_encryption_preferred", "smb_ntlm_unauthenticated", "check_window", "tls_pinned",
]);
export type ProfileWarning = z.infer<typeof ProfileWarning>;

/**
 * What the owner's screen gets: the profile without `secretRef` and the target digest (the owner needs only
 * whether a secret is saved), plus what follows from the owner's decisions and the last probe. The path of an
 * unfinished probe object is shown so the owner can remove it if Commander could not.
 */
export const ProfileView = profileVariants({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  hasSecret: z.boolean(),
  probe: ProbeResult.nullable(),
  probeStale: z.boolean(),
  probePath: z.string().max(200).nullable(),
  /** Every probe object not yet confirmed as removed, so the owner can clean up by hand. */
  probeMarks: z.array(z.string().max(200)).max(8),
  /** Grows by one at every change of the target; a dialog sends the one it was opened with. */
  targetGeneration: z.int().min(0),
  /** Grows at every change of the profile; an edit form sends the one it was opened with. */
  revision: z.int().min(0),
  secretAt: z.iso.datetime().nullable(),
  warnings: z.array(ProfileWarning).max(8),
  write: WriteAccessView,
  /** What the protocol's registry entry says Commander allows here; null for a protocol that is not registered. */
  matrix: CapabilityMatrix.nullable().optional(),
  addressMismatch: z.literal(true).optional(),
  secretSupported: z.literal(false).optional(),
  extensionState: z.enum(["disabled", "modified", "incompatible", "crashed"]).nullable().optional(),
});
export type ProfileView = z.infer<typeof ProfileView>;

export function toProfileView(profile: ConnectionProfile, extra: { probePath?: string | null; probeMarks?: string[]; targetGeneration?: number; revision?: number; secretAt?: string | null; matrix?: CapabilityMatrix | null; probeStale?: boolean; addressMismatch?: boolean; secretSupported?: boolean; extensionState?: ProfileView["extensionState"] } = {}): ProfileView {
  const { secretRef, target: _target, extensionId: _extensionId, ...rest } = profile;
  return ProfileView.parse({
    ...rest, hasSecret: secretRef !== null, probeStale: extra.probeStale === true || (profile.probe !== null && !probeFresh(profile)),
    probePath: extra.probePath ?? null, probeMarks: extra.probeMarks ?? [], targetGeneration: extra.targetGeneration ?? 0, revision: extra.revision ?? 0, secretAt: extra.secretAt ?? null, warnings: profileWarnings(profile), write: writeAccess(profile), matrix: extra.matrix ?? null, ...(extra.secretSupported === false ? { secretSupported: false } : {}), ...(extra.addressMismatch ? { addressMismatch: true } : {}), ...(extra.extensionState ? { extensionState: extra.extensionState } : {}),
  });
}

/** Warnings the profile view shows next to the owner's own decisions. */
export function profileWarnings(profile: ProfileDraft | ConnectionProfile): ProfileWarning[] {
  const warnings: ProfileWarning[] = [];
  if ((profile.protocol === "ftp" || ExtensionProtocol.safeParse(profile.protocol).success) && "tls" in profile && profile.tls === "none") warnings.push("ftp_plaintext");
  if (!("config" in profile) && profile.protocol === "smb") {
    if (profile.encryption === "preferred") warnings.push("smb_encryption_preferred");
    warnings.push("smb_ntlm_unauthenticated");
  }
  if ("checkWindowConsent" in profile && profile.checkWindowConsent) warnings.push("check_window");
  if ("tlsPin" in profile && profile.tlsPin) warnings.push("tls_pinned");
  return warnings;
}

/** Persisted network profiles predate address modes and keep their original shape. */
export function profileAddress(profile: ProfileDraft | ConnectionProfile | ProfileView): "network" | "none" {
  return "address" in profile && profile.address === "none" ? "none" : "network";
}

export function profileMachine(profile: ConnectionProfile | ProfileView): string {
  return ("host" in profile ? `${profile.host}:${profile.port}` : profile.name).slice(0, 200);
}

type TargetInput = { protocol: NetworkProtocol; address?: "network" | "none"; host?: string; port?: number; bucket?: string; share?: string; root?: string; config?: Record<string, string | number | boolean>; tls?: string; tlsPin?: TlsPin | null; plaintextConsent?: boolean; extensionId?: string };
/**
 * Digest of the address a secret is sent to: protocol, host (case-folded), port, and the bucket, share or
 * root. A change of any of them is a new target (ADR 0003 §1); username, region and name are not.
 */
export async function targetDigest(input: TargetInput): Promise<string> {
  const resource = input.protocol === "s3" ? input.bucket : input.protocol === "smb" ? input.share : input.root;
  const extensionTarget = input.config ? [input.extensionId, input.tls, input.tlsPin?.sha256, input.plaintextConsent,
    Object.entries(input.config).sort(([a], [b]) => a.localeCompare(b, "en"))] : [];
  const canonical = JSON.stringify(input.address === "none"
    ? [input.protocol, "none", input.extensionId, Object.entries(input.config ?? {}).sort(([a], [b]) => a.localeCompare(b, "en"))]
    : [input.protocol, input.host?.toLowerCase(), input.port, resource ?? "", ...extensionTarget]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** What a later connection saw. `undefined` = not observed, so not compared. */
export type ProbeObservation = { server?: string | null; etag?: string | null };

/** The probe holds while the target digest matches and every observed value still equals the recorded one. */
export function probeFresh(profile: ConnectionProfile, observed?: ProbeObservation): boolean {
  const { probe } = profile;
  if (!probe || probe.target !== profile.target) return false;
  if (observed?.server !== undefined && observed.server !== probe.server) return false;
  if (observed?.etag !== undefined && observed.etag !== probe.etag) return false;
  return true;
}

export type WriteAccess = {
  state: "unverified" | "atomic" | "unconfirmed" | "window" | "stale";
  /** The provider may declare the `write` capability. */
  write: boolean;
  /** The write has a check window (a concurrent writer may be lost); only with the owner's consent. */
  window: boolean;
  atomicReplace: boolean;
  /** Present (true) only when the probe proved that the server honours If-Match on DELETE: removal then has no check window. */
  conditionalDelete?: boolean;
  /** Present (true) only from a FRESH probe that proved the server keeps the time of a copy; a stale probe drops it. */
  keepsTime?: boolean;
};

/**
 * Write capabilities of a profile (ADR 0003 §3.1–3.2). Without a fresh probe that proved an atomic
 * "create if absent" and without the owner's `checkWindowConsent`, `write` is not declared: the planner
 * answers `unsupported/capability_write` before the first byte. A stale probe never grants anything alone
 * and always drops `atomicReplace` until the owner runs `profile_test` again.
 */
export function writeAccess(profile: ConnectionProfile, observed?: ProbeObservation): WriteAccess {
  if ("config" in profile) return { state: "unconfirmed", write: false, window: false, atomicReplace: false };
  const consent = "checkWindowConsent" in profile && profile.checkWindowConsent;
  if (!("config" in profile) && profile.protocol === "smb") {
    // SMB creates atomically (rename without replace) once the probe proved it, and never has a "write with a window": the
    // consent only allows a REPLACEMENT with a version check that has a window (no conditional rename exists).
    const unproven = (state: WriteAccess["state"]): WriteAccess => ({ state, write: false, window: false, atomicReplace: false });
    if (!profile.probe) return unproven("unverified");
    if (!probeFresh(profile, observed)) return unproven("stale");
    if (!profile.probe.atomicCreate) return unproven("unconfirmed");
    return { state: "atomic", write: true, window: false, atomicReplace: profile.probe.atomicReplace && consent, ...(profile.probe.keepsTime ? { keepsTime: true as const } : {}) };
  }
  const windowed = (state: WriteAccess["state"]): WriteAccess => ({ state, write: consent, window: consent, atomicReplace: false });
  if (!profile.probe) return consent ? windowed("window") : { state: "unverified", write: false, window: false, atomicReplace: false };
  if (!probeFresh(profile, observed)) return consent ? windowed("stale") : { state: "stale", write: false, window: false, atomicReplace: false };
  const deletes = {
    ...(profile.probe.atomicDelete ? { conditionalDelete: true as const } : {}),
    ...(profile.probe.keepsTime ? { keepsTime: true as const } : {}),
  };
  if (profile.probe.atomicCreate) return { state: "atomic", write: true, window: false, atomicReplace: profile.probe.atomicReplace, ...deletes };
  if (consent) return { state: "window", write: true, window: true, atomicReplace: profile.probe.atomicReplace, ...deletes };
  return { state: "unconfirmed", write: false, window: false, atomicReplace: false, ...(profile.probe.keepsTime ? { keepsTime: true as const } : {}) };
}

/** The secret as the owner types it: S3 key pair, or a password for the other protocols. */
export const SecretInput = z.union([
  z.strictObject({ secretAccessKey: z.string().min(1).max(4096), sessionToken: z.string().min(1).max(16_384).optional() }),
  z.strictObject({ password: z.string().min(1).max(1024) }),
  z.strictObject({ fields: SecretProfileFields }),
]);
export type SecretInput = z.infer<typeof SecretInput>;

/** What Vault stores under one `ref`: the secret bound to the target it was entered for. */
export const SecretEnvelope = z.strictObject({ v: z.literal(1), target: hex64, secret: SecretInput });
export type SecretEnvelope = z.infer<typeof SecretEnvelope>;

/** Does this secret shape belong to the protocol? S3 takes a key pair, the others a password. */
export function secretMatches(protocol: NetworkProtocol, secret: SecretInput): boolean {
  return protocol === "s3" ? "secretAccessKey" in secret : BuiltinNetworkProtocol.safeParse(protocol).success ? "password" in secret : "fields" in secret;
}
