import { z } from "zod";
import { MAX_WINDOW_BLOCKS, ViewerBlock } from "../extension/viewer-document.ts";
import { ProfileSchema, ProviderAddress } from "../extension/profile-schema.ts";
import { ExtensionManifest } from "../extension/manifest.ts";
import {
  ConflictDecision, ConflictPolicy, Endpoint, EndpointId, Entry, Initiator, JobProgress, JobState,
  OperationJob, OperationKind, OperationPlan, Permission, ProviderKind, ResourceRef, Verify, Fingerprint,
} from "../model.ts";
import { CommanderErrorShape, ErrorCode, ErrorReason } from "../errors.ts";
import { NetworkProtocol, ProbeKey, ProbeResult, ProfileDraft, ProfileView, SecretInput } from "../connection-profile.ts";
import { NameSegment, ResourcePath } from "../path.ts";
import { LIST_PAGE_MAX } from "../provider.ts";
import { RenamePattern } from "../rename-pattern.ts";
import { IMAGE_MIMES, MAX_RESPONSE_BYTES, MAX_VIEW_BYTES, VIEW_KINDS } from "../preview.ts";
import { Size } from "../size.ts";
import { sftpMethods } from "./remote-hub-sftp.ts";

const empty = z.strictObject({});
const jobId = z.strictObject({ jobId: z.uuid() });
// S17: файлы внутри каталога, чьё создание не подтверждено, в план не входят и считаются здесь.
export const RetryResult = z.strictObject({
  plan: OperationPlan.nullable(),
  excluded: z.array(z.strictObject({ count: z.int().min(1), reason: z.literal("parent_unconfirmed") })),
});
export type RetryResult = z.infer<typeof RetryResult>;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const threadId = z.string().min(1).max(64);
export const GrantKey = z.strictObject({
  threadId,
  endpoint: EndpointId.or(z.literal("*")),
  scope: ResourcePath,
});
export type GrantKey = z.infer<typeof GrantKey>;
export const AgentGrant = GrantKey.extend({ permissions: z.array(Permission).min(1).max(6) });
export type AgentGrant = z.infer<typeof AgentGrant>;

// A network profile (S3, WebDAV, SMB, FTP) is an endpoint whose provider is its protocol. `ProviderKind` in the
// model stays as it is (S25 owns it); only the owner's view widens it.
export const EndpointView = Endpoint.extend({
  provider: z.union([ProviderKind, NetworkProtocol]),
  consent: z.enum(["none", "pending", "granted", "revoked"]).optional(),
});
export type EndpointView = z.infer<typeof EndpointView>;

// S24: the certificate a server presented, for the owner to compare and pin. Public data, not a secret.
export const TlsCandidate = z.strictObject({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  subject: z.string().max(300),
  notAfter: z.string().max(40),
  selfSigned: z.boolean(),
  certPem: z.string().min(1).max(16_384),
});
export type TlsCandidate = z.infer<typeof TlsCandidate>;
export const ProbeStep = z.strictObject({ id: z.string().min(1).max(40), ok: z.boolean() });
export const ProfileTestOutput = z.discriminatedUnion("kind", [
  // Step one: nothing is sent. The owner sees the exact object that the probe will write.
  z.strictObject({ kind: z.literal("confirm"), probePath: ProbeKey, token: z.uuid() }),
  z.strictObject({
    kind: z.literal("result"), profile: ProfileView, tls: TlsCandidate.nullable(), steps: z.array(ProbeStep).max(20),
    cleanup: z.enum(["removed", "left", "none"]), probe: ProbeResult.nullable(),
  }),
]);
export type ProfileTestOutput = z.infer<typeof ProfileTestOutput>;

export const PlanInput = z.strictObject({
  kind: OperationKind,
  sources: z.array(ResourceRef).max(100_000),
  targetDir: ResourceRef.nullable(),
  newName: NameSegment.nullable(),
  conflictPolicy: ConflictPolicy,
  verify: Verify,
  // S12: a batch rename of every source by a pattern (rename only; newName is then null).
  pattern: RenamePattern.nullable().optional(),
});

export const DamagedJob = z.strictObject({
  id: z.uuid(), state: z.literal("unknown"), damaged: z.literal(true),
  message: z.literal("Stored job is damaged"),
  createdAt: z.iso.datetime(),
});
export type DamagedJob = z.infer<typeof DamagedJob>;
export const JobView = z.union([OperationJob, DamagedJob]);
export const AgentJob = z.strictObject({
  id: z.uuid(), state: JobState, awaitsOwner: z.boolean(), progress: JobProgress, initiator: Initiator,
  // S14b: refused entries by code and reason, with a count and without names.
  refusals: z.array(z.strictObject({ code: ErrorCode, reason: ErrorReason, count: z.int().min(1) })).max(64).optional(),
});

const tab = z.strictObject({
  endpoint: EndpointId,
  path: ResourcePath,
  sort: z.strictObject({ by: z.enum(["name", "kind", "size", "mtime"]), direction: z.enum(["asc", "desc"]) }),
  filter: z.string().max(1024),
  selection: z.array(NameSegment).max(10_000),
  scrollTop: z.number().min(0).max(Number.MAX_SAFE_INTEGER),
});
const pane = z.strictObject({ tabs: z.array(tab).max(32), activeTab: z.int().min(0).max(31).nullable() })
  .refine(({ tabs, activeTab }) => tabs.length === 0 ? activeTab === null : activeTab !== null && activeTab < tabs.length);
const scanBytes = z.string().regex(/^(0|[1-9]\d{0,25})$/);
const scanId = z.strictObject({ scanId: z.uuid() });
const searchRequestId = z.strictObject({ clientRequestId: z.uuid() });
const scanControl = {
  estimateOnly: z.boolean().optional(),
  estimateId: z.uuid().optional(),
};
const ChecksumRequest = z.strictObject({ kind: z.literal("checksum"), ref: ResourceRef });
const DirectoryScanRequest = z.strictObject({
  kind: z.literal("dirs"), left: ResourceRef, right: ResourceRef,
  by: z.enum(["size+mtime", "sha256"]), mtimeToleranceMs: z.int().min(0).max(86_400_000).default(2000),
  limit: z.int().min(1).max(LIST_PAGE_MAX).default(100),
});
export const ChecksumScan = ChecksumRequest.extend(scanControl);
export const CompareScan = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("files"), left: ResourceRef, right: ResourceRef,
    mode: z.enum(["size", "sha256", "bytes"]), ...scanControl,
  }),
  DirectoryScanRequest.extend(scanControl),
]);
// S11: wire sizes are decimal strings; search uses bigint internally.
export const SearchScan = z.strictObject({
  clientRequestId: z.uuid().optional(),
  kind: z.literal("search"),
  root: ResourceRef,
  name: z.union([z.strictObject({ glob: z.string().min(1).max(256) }),
    z.strictObject({ regex: z.string().min(1).max(256) })]).optional(),
  minSize: Size.optional(), maxSize: Size.optional(),
  modifiedAfter: z.iso.datetime().optional(), modifiedBefore: z.iso.datetime().optional(),
  content: z.strictObject({ text: z.string().min(1).max(1024).regex(/^[^\r\n]+$/), caseSensitive: z.boolean() }).optional(),
  limits: z.strictObject({
    maxDepth: z.int().min(1).max(32).default(32),
    maxEntries: z.int().min(1).max(100_000).default(100_000),
    maxBytesRead: Size.optional(),
  }).prefault({}),
  ...scanControl,
});
const searchResult = z.strictObject({
  hits: z.array(z.strictObject({
    ref: ResourceRef, entry: Entry,
    line: z.strictObject({ number: z.int().min(1), text: z.string().max(400) }).optional(),
  })).max(100_000),
  partial: z.boolean(),
});
const savedChecksum = scanId.extend({ request: ChecksumRequest });
const savedComparison = scanId.extend({ request: DirectoryScanRequest });
export type SavedUiScan = { scanId: string; request: z.output<typeof ChecksumRequest> | z.output<typeof DirectoryScanRequest> };
// S11: saved panels hold a scan reference; rows remain in the bounded ScanRunner cache.
const savedSearch = scanId.extend({ root: ResourceRef });
export type SavedSearch = z.output<typeof savedSearch>;
export const UiState = z.strictObject({
  left: pane,
  right: pane,
  activePane: z.enum(["left", "right"]),
  layout: z.enum(["horizontal", "vertical"]),
  split: z.number().min(0.1).max(0.9),
  lastChecksum: savedChecksum.optional(),
  lastComparison: savedComparison.optional(),
  searchPanels: z.strictObject({ left: savedSearch.optional(), right: savedSearch.optional() }).optional(),
  inspectorCollapsed: z.boolean().optional(),
});
export type UiState = z.infer<typeof UiState>;

const uiScope = z.strictObject({ threadId: threadId.optional() });

export const ScanJobView = z.strictObject({
  id: z.uuid(),
  kind: z.enum(["checksum", "compare", "search"]),
  initiator: Initiator,
  endpoints: z.array(EndpointId),
  state: z.enum(["running", "done", "failed", "cancelled", "interrupted"]),
  progress: z.strictObject({ items: z.int().nonnegative(), bytes: scanBytes, bytesPlanned: scanBytes.nullable() }),
  partial: z.boolean(),
  error: CommanderErrorShape.nullable(),
});
export type ScanJobView = z.infer<typeof ScanJobView>;
const scanResult = z.union([
  searchResult,
  z.strictObject({ sha256: digest }),
  z.strictObject({ comparison: z.enum(["same", "different"]) }),
  z.strictObject({
    onlyLeft: z.array(Entry).max(LIST_PAGE_MAX), onlyRight: z.array(Entry).max(LIST_PAGE_MAX),
    differ: z.array(z.tuple([Entry, Entry])).max(LIST_PAGE_MAX),
    equal: z.array(z.tuple([Entry, Entry])).max(LIST_PAGE_MAX).optional(), same: z.int().nonnegative(), partial: z.boolean(),
  }),
]);
export type ScanResult = z.infer<typeof scanResult>;

export const ScanEstimateView = z.strictObject({
  estimateId: z.uuid(), bytesPlanned: scanBytes,
  bytesByEndpoint: z.array(z.strictObject({ endpoint: EndpointId, bytesPlanned: scanBytes })).min(1).max(2),
});
export type ScanEstimateView = z.infer<typeof ScanEstimateView>;
export const ScanGetView = z.strictObject({
  job: ScanJobView, result: scanResult.nullable(), reason: z.literal("result_expired").optional(),
});
export type ScanGetView = z.infer<typeof ScanGetView>;
const FileVersion = Fingerprint.pick({ size: true, mtimeNs: true, version: true });

// S13: an estimate ID is obtained from the S10 directory scan for remote SHA-256.
export const SyncInput = z.strictObject({
  left: ResourceRef, right: ResourceRef,
  direction: z.enum(["left-to-right", "right-to-left", "both"]),
  by: z.enum(["size+mtime", "sha256"]),
  includeDeletes: z.boolean().default(false),
  filters: z.strictObject({ exclude: z.array(z.string().min(1).max(1024)).max(LIST_PAGE_MAX) }).optional(),
  estimateId: z.uuid().optional(),
});
export const SyncResult = z.strictObject({
  id: z.uuid(),
  copies: z.array(OperationPlan).max(2),
  deletes: OperationPlan.nullable(),
  conflicts: z.array(z.strictObject({ left: Entry, right: Entry, reason: z.enum(["target_newer", "differs", "unknown"]) })).max(LIST_PAGE_MAX),
});

// S16: UI-only session and editor methods.
import { editRpcSchemas } from "./edit.ts";

const extensionId = z.strictObject({ id: ExtensionManifest.shape.id });
const sourcePath = z.string().min(1).max(4096);
const GitExtensionSource = z.strictObject({ kind: z.literal("git"), url: z.url().max(4096), ref: z.string().min(1).max(1024) });
export const ExtensionSource = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("dir"), path: sourcePath }),
  z.strictObject({ kind: z.literal("archive"), path: sourcePath }),
  GitExtensionSource,
]);
export type ExtensionSource = z.infer<typeof ExtensionSource>;

// Older S36 records can omit provenance. New Git installs record the resolved commit and ref kind.
export const InstalledExtensionSource = GitExtensionSource.extend({
  commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  refType: z.enum(["branch", "tag", "commit"]),
  mutable: z.boolean(),
}).or(ExtensionSource);
export type InstalledExtensionSource = z.infer<typeof InstalledExtensionSource>;

const extensionFilePath = z.string().refine((path) =>
  !/[\\:\u0000-\u001f\u007f]/.test(path)
  && path.split("/").every((part) => part && part !== "." && part !== ".."));
export const EXTENSION_MODIFIED_FILE_LIMIT = 20;
const modifiedFiles = z.strictObject({
  files: z.array(z.strictObject({
    path: extensionFilePath,
    kind: z.enum(["added", "removed", "changed"]),
    expected: digest.optional(),
    actual: digest.optional(),
  })).min(1).max(EXTENSION_MODIFIED_FILE_LIMIT),
  remaining: z.int().nonnegative(),
});
const emptyModifiedFiles = { files: z.tuple([]), remaining: z.literal(0) };
export const ExtensionModified = z.discriminatedUnion("status", [
  modifiedFiles.extend({ status: z.literal("differences"), reviewDigest: digest }),
  z.strictObject({ ...emptyModifiedFiles, status: z.literal("matches_after_change"), reviewDigest: digest }),
  z.strictObject({ ...emptyModifiedFiles, status: z.literal("incomplete"), reason: z.enum(["unsafe_package", "read_failed"]) }),
]);
export type ExtensionModified = z.infer<typeof ExtensionModified>;

const extensionToken = z.string().regex(/^[0-9a-f]{64}$/);
const inspectionDetails = z.strictObject({
  manifest: ExtensionManifest,
  permissions: ExtensionManifest.shape.permissions,
  contributes: ExtensionManifest.shape.contributes,
  platform: z.strictObject({ platform: z.string(), arch: z.string(), available: z.boolean() }),
  apiCompatible: z.boolean(),
});
const ExtensionInspection = z.discriminatedUnion("status", [
  inspectionDetails.extend({ status: z.literal("ready"), token: extensionToken }),
  inspectionDetails.partial().extend({ status: z.literal("refused"), refusal: CommanderErrorShape }),
]);
export type ExtensionInspection = z.infer<typeof ExtensionInspection>;

export const ExtensionProfileProtocol = z.strictObject({
  kind: NetworkProtocol,
  address: ProviderAddress.optional(),
  title: z.string(),
  profileSchema: ProfileSchema,
});
export type ExtensionProfileProtocol = z.infer<typeof ExtensionProfileProtocol>;

export const InstalledExtension = z.strictObject({
  ...extensionId.shape,
  version: ExtensionManifest.shape.version,
  dir: z.string(),
  source: InstalledExtensionSource,
  sha256Manifest: digest,
  state: z.enum(["enabled", "disabled", "incompatible", "crashed", "modified"]),
  installedAt: z.iso.datetime(),
  active: z.boolean(),
  manifest: ExtensionManifest,
  modified: ExtensionModified.optional(),
});
export type InstalledExtension = z.infer<typeof InstalledExtension>;

export const ExtensionRecoveryStatus = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("pending") }),
  z.strictObject({ status: z.literal("ready") }),
  z.strictObject({ status: z.literal("failed"), reason: z.enum(["busy_timeout", "storage_error"]) }),
]);
export type ExtensionRecoveryStatus = z.infer<typeof ExtensionRecoveryStatus>;

export const extensionRpcSchemas = {
  extension_list: { input: empty, output: z.strictObject({ extensions: z.array(InstalledExtension), recovery: ExtensionRecoveryStatus }) },
  extension_inspect: { input: z.strictObject({ source: ExtensionSource }), output: ExtensionInspection },
  extension_install: { input: z.strictObject({ token: extensionToken }), output: InstalledExtension },
  extension_enable: { input: extensionId, output: InstalledExtension },
  extension_disable: { input: extensionId, output: InstalledExtension },
  extension_remove: { input: extensionId, output: empty },
  extension_update: { input: extensionId.extend({ token: extensionToken }), output: InstalledExtension },
  extension_rollback: { input: extensionId, output: InstalledExtension },
  extension_confirm_modified: { input: extensionId.extend({ reviewDigest: digest }), output: InstalledExtension },
  extension_journal: {
    input: extensionId,
    output: z.strictObject({ lines: z.array(z.strictObject({
      version: ExtensionManifest.shape.version, source: z.enum(["host", "stdout", "stderr"]), text: z.string(),
    })), recovery: ExtensionRecoveryStatus }),
  },
  extension_retry_recovery: { input: empty, output: z.strictObject({ recovery: ExtensionRecoveryStatus }) },
};

export const ViewerKey = z.string().min(1);
const viewerDocId = z.uuid();
const viewerIndex = z.int().nonnegative();
const viewerWindow = {
  total: viewerIndex.optional(),
  totalLines: viewerIndex.optional(),
  window: z.array(ViewerBlock).max(MAX_WINDOW_BLOCKS),
};
const viewerChoice = z.strictObject({
  key: ViewerKey, extensionId: z.string(), viewerId: z.string(), title: z.string(),
  version: z.string(), priority: z.int(),
});
const viewerInfo = { size: Size, choices: z.array(viewerChoice) };
export const ViewerReadEstimate = z.strictObject({ estimateId: z.uuid(), bytesPlanned: Size });
export type ViewerReadEstimate = z.infer<typeof ViewerReadEstimate>;
export const ViewerConsent = ViewerReadEstimate.extend({ code: z.literal("viewer_read_consent") });
const viewerOpened = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("builtin"), ...viewerInfo }),
  z.strictObject({ kind: z.literal("extension"), docId: viewerDocId, canResume: z.literal(true).optional(), selected: viewerChoice, ...viewerInfo, ...viewerWindow }),
  ViewerReadEstimate.extend({ kind: z.literal("consent"), selected: viewerChoice, ...viewerInfo }),
  z.strictObject({ kind: z.literal("failure"), selected: viewerChoice, error: CommanderErrorShape, ...viewerInfo }),
]);
export type ViewerOpened = z.infer<typeof viewerOpened>;

export const rpcSchemas = {
  ...extensionRpcSchemas,
  viewer_open: {
    input: ResourceRef.extend({
      viewerId: ViewerKey.optional(), estimateId: z.uuid().optional(), resumeDocId: viewerDocId.optional(),
    }).refine(({ estimateId, resumeDocId }) => !estimateId || !resumeDocId),
    output: viewerOpened,
  },
  viewer_window: {
    input: z.strictObject({ docId: viewerDocId, from: viewerIndex, count: z.int().min(1).max(MAX_WINDOW_BLOCKS) }),
    output: z.strictObject({ from: viewerIndex, ...viewerWindow }),
  },
  viewer_close: { input: z.strictObject({ docId: viewerDocId }), output: empty },
  ...editRpcSchemas,
  sync_create: { input: SyncInput, output: SyncResult },
  endpoints_list: { input: empty, output: z.strictObject({ endpoints: z.array(EndpointView) }) },
  endpoint_home: { input: z.strictObject({ endpoint: EndpointId }), output: z.strictObject({ path: ResourcePath }) },
  dir_list: {
    input: z.strictObject({ ref: ResourceRef, cursor: z.string().max(2048).nullable().default(null), limit: z.int().min(1).max(LIST_PAGE_MAX).default(100) }),
    output: z.strictObject({ entries: z.array(Entry).max(LIST_PAGE_MAX), cursor: z.string().max(2048).nullable() }),
  },
  entry_stat: { input: z.strictObject({ ref: ResourceRef }), output: Entry.nullable() },
  // Window of a file for F3 and the agent read tool. A reply is at most 1 MiB as JSON (the agent's
  // tool result is measured with its text escaped). `modes` lists what the file offers; `mode` picks
  // one. `expect` is the version of an earlier window, so chunks of one view share a version.
  file_read: {
    input: z.strictObject({
      ref: ResourceRef,
      offset: Size.default("0"),
      length: z.int().min(1).max(MAX_VIEW_BYTES).default(MAX_VIEW_BYTES),
      mode: z.enum(["auto", ...VIEW_KINDS]).default("auto"),
      expect: FileVersion.optional(),
    }),
    output: z.strictObject({
      version: FileVersion,
      modes: z.array(z.enum(VIEW_KINDS)).min(1).max(3),
      view: z.discriminatedUnion("kind", [
        z.strictObject({ kind: z.literal("text"), text: z.string().max(MAX_RESPONSE_BYTES), truncated: z.boolean() }),
        z.strictObject({
          kind: z.literal("image"),
          mime: z.enum(IMAGE_MIMES),
          base64: z.string().max(MAX_RESPONSE_BYTES),
          truncated: z.boolean(),
        }),
        z.strictObject({
          kind: z.literal("binary"),
          lines: z.array(z.string().max(160)).max(MAX_RESPONSE_BYTES / 16),
          truncated: z.boolean(),
          shown: z.int().nonnegative().max(MAX_RESPONSE_BYTES),
          total: Size,
        }),
        z.strictObject({ kind: z.literal("chunk"), offset: Size, base64: z.string().max(MAX_RESPONSE_BYTES), truncated: z.boolean() }),
      ]),
    }),
  },
  plan_create: { input: PlanInput, output: OperationPlan },
  plan_run: { input: z.strictObject({ planId: z.uuid(), digest }), output: OperationJob },
  // Обычная выдача идёт по updated_at DESC (при равенстве по id ASC).
  // Фильтр с unknown сканирует по rowid DESC. nextCursor может прийти
  // с пустым jobs. Передайте его как cursor с тем же фильтром.
  job_list: {
    input: z.strictObject({
      states: z.array(JobState).max(9).optional(),
      limit: z.int().min(1).max(200).default(100),
      cursor: z.string().regex(/^-?(?:0|[1-9]\d{0,18})$/).optional(),
    }).refine(({ cursor, states }) => cursor === undefined || states?.includes("unknown") === true),
    output: z.strictObject({ jobs: z.array(JobView).max(200), nextCursor: z.string().optional() }),
  },
  job_get: { input: jobId, output: JobView.nullable() },
  job_decide: { input: ConflictDecision.extend(jobId.shape), output: empty },
  job_cancel: { input: jobId, output: empty },
  // S17: план повтора failed и неподтверждённых unknown-элементов; запускается через plan_run.
  job_retry: { input: jobId, output: RetryResult },
  // Read-only preflight for an owner client. Approval repeats validation against live metadata.
  plan_check: {
    input: jobId.extend({ digest }),
    output: z.discriminatedUnion("ok", [
      z.strictObject({ ok: z.literal(true), checkedAt: z.iso.datetime() }),
      z.strictObject({
        ok: z.literal(false), checkedAt: z.iso.datetime(),
        changed: z.array(z.strictObject({
          index: z.int().nonnegative(),
          reason: z.enum(["source_changed", "target_changed"]),
        })).min(1).max(100_000),
      }),
    ]),
  },
  plan_approve: { input: jobId.extend({ digest }), output: OperationJob },
  plan_reject: { input: jobId.extend({ digest }), output: OperationJob },
  agent_grants_list: { input: empty, output: z.strictObject({ grants: z.array(AgentGrant).max(256) }) },
  agent_grants_set: { input: z.strictObject({ grant: AgentGrant }), output: empty },
  agent_grants_revoke: { input: GrantKey, output: empty },
  sftp_request_access: {
    input: sftpMethods.hub_sftp_request_access.input.omit({ reason: true }),
    output: sftpMethods.hub_sftp_request_access.output,
  },
  ui_state_get: { input: uiScope, output: z.strictObject({ state: UiState.nullable() }) },
  ui_state_set: { input: uiScope.extend({ state: UiState }), output: empty },
  // Estimate with metadata only, then pass the issued estimate ID after confirmation.
  scan_start: {
    input: z.union([ChecksumScan, CompareScan, SearchScan]),
    output: z.union([ScanEstimateView, ScanJobView]),
  },
  scan_get: { input: scanId, output: ScanGetView.nullable() },
  // S14: archives open as read-only panels. The copy and the helper live on the server; the password of an
  // encrypted archive comes only from the owner's dialog (archive_password) and is never returned.
  archive_open: {
    input: z.strictObject({ source: ResourceRef, estimateOnly: z.boolean().optional(), estimateId: z.uuid().optional() }),
    // A remote archive is copied to the server first: the first call (estimateOnly) answers how many bytes the
    // copy reads, the second (with that estimateId) opens it. The id is one-time and bound to owner, ref and version.
    output: z.union([
      z.strictObject({ archiveId: z.uuid(), endpoint: EndpointId, entries: z.int().min(0), encrypted: z.boolean() }),
      z.strictObject({ estimateId: z.uuid(), bytesPlanned: Size, source: ResourceRef }),
    ]),
  },
  // After a restart an archive tab names an archive id whose copy is gone: the owner estimates and confirms again.
  archive_resume: {
    input: z.strictObject({ archiveId: z.uuid(), estimateOnly: z.boolean().optional(), estimateId: z.uuid().optional() }),
    output: z.union([
      z.strictObject({ archiveId: z.uuid(), endpoint: EndpointId, entries: z.int().min(0), encrypted: z.boolean() }),
      z.strictObject({ estimateId: z.uuid(), bytesPlanned: Size, source: ResourceRef }),
    ]),
  },
  archive_close: { input: z.strictObject({ archiveId: z.uuid() }), output: empty },
  archive_password: {
    input: z.strictObject({ archiveId: z.uuid(), password: z.string().min(1).max(256) }),
    output: z.strictObject({ accepted: z.boolean() }),
  },
  archive_password_cancel: { input: z.strictObject({ archiveId: z.uuid() }), output: empty },
  scan_cancel: { input: z.union([scanId, searchRequestId]), output: empty },
  // S24: connection profiles are the owner's. An agent has no profile method, only grants on a profile endpoint.
  profile_list: { input: empty, output: z.strictObject({ profiles: z.array(ProfileView).max(256), extensionProtocols: z.array(ExtensionProfileProtocol).optional() }) },
  profile_create: { input: ProfileDraft, output: ProfileView },
  profile_update: {
    input: z.strictObject({ id: z.uuid(), profile: ProfileDraft, revision: z.int().min(0) }),
    output: z.strictObject({ profile: ProfileView, retargeted: z.boolean() }),
  },
  // The owner confirms a leftover probe object was removed by hand; Commander cannot prove it, so only the owner closes the mark.
  profile_probe_resolve: { input: z.strictObject({ id: z.uuid(), probePath: ProbeKey }), output: empty },
  profile_remove: { input: z.strictObject({ id: z.uuid() }), output: empty },
  // The secret travels in this one call and is never echoed; it is not a field of create or update.
  profile_set_secret: { input: z.strictObject({ id: z.uuid(), secret: SecretInput, generation: z.int().min(0) }), output: empty },
  // The only way to write for a probe. Without `confirm` nothing is sent; with it, the owner has seen `probePath`.
  profile_test: {
    input: z.strictObject({ id: z.uuid(), generation: z.int().min(0), confirm: z.strictObject({ probePath: ProbeKey, token: z.uuid() }).optional() }),
    output: ProfileTestOutput,
  },
};

export type RpcInput<M extends keyof typeof rpcSchemas> = z.output<(typeof rpcSchemas)[M]["input"]>;
