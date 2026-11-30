/// <reference lib="es2024.string" />

import { z } from "zod";

export const ErrorCode = z.enum([
  "invalid_path", "invalid_name", "not_found", "already_exists", "not_a_directory", "is_a_directory",
  "permission_denied", "read_only", "no_space", "changed_since_plan",
  "connection_failed", "host_key_rejected", "auth_failed", "consent_required",
  "cancelled", "timeout", "unsupported", "limit_exceeded", "outcome_unknown", "internal",
  "invalid_archive", "extension_failed",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** Capability names live here: model.ts imports this file, so the list cannot be imported back. */
export const CAPABILITY_NAMES = [
  "list", "stat", "read", "write", "mkdir", "rename", "remove",
  "atomicReplace", "serverSideCopy", "seek", "checksum", "watch", "trash", "permissions",
] as const;
const CAPABILITY_REASONS = CAPABILITY_NAMES.map((name) => `capability_${name}` as const);

/** Closed reason set per code (S14 archives). A reason is valid only under its own code. */
export const ERROR_REASONS = {
  invalid_archive: [
    "bad_tar", "bad_zip", "bad_eocd", "bad_zip64", "bad_range", "bad_pax", "count_mismatch", "scan_mismatch",
    "overlapping_entries", "local_name_mismatch", "multi_volume", "truncated", "size_overflow", "duplicate_name",
    "crc_mismatch", "size_mismatch", "aes_auth_failed", "name_collision",
  ],
  limit_exceeded: [
    "meta_too_large", "directory_too_large", "too_many_entries", "name_too_long", "ratio", "total_bytes",
    "too_many_open_archives", "too_many_streams", "too_many_extension_inspections", "too_many_viewer_sessions",
  ],
  auth_failed: ["password_required", "bad_password", "credential_unavailable", "credential_missing"],
  consent_required: ["archive_copy", "encryption_consent"],
  unsupported: [
    ...CAPABILITY_REASONS,
    "link_not_supported", "link_escapes", "encryption_unsupported", "v7_tar", "pax_size", "unsupported_format",
    "unsupported_compression", "archives_unavailable", "special_file",
    // SMB (S29): the server speaks only SMB 1 (or SMB 2.x where 3.0 is the floor); a name no operation can carry.
    "smb1", "name_not_representable",
  ],
  connection_failed: ["tls_rejected", "signature_required", "host_offline"],
  // WebDAV: the target's version could not be confirmed against the plan (no strong tag, or no usable proof): nothing is known to have changed.
  changed_since_plan: ["version_unproven"],
  // Task 3c: a directory to remove still holds something; the runner turns exactly this refusal into a conflict.
  is_a_directory: ["not_empty"],
  internal: ["helper_checksum_failed", "helper_version_mismatch", "helper_crashed", "protocol_error"],
  extension_failed: ["timeout", "crashed", "incompatible", "modified", "protocol_error", "disabled", "store_busy"],
} as const satisfies Partial<Record<ErrorCode, readonly string[]>>;

type Reason = (typeof ERROR_REASONS)[keyof typeof ERROR_REASONS][number];
export const ErrorReason = z.enum([...new Set<Reason>(Object.values(ERROR_REASONS).flat())]);
export type ErrorReason = z.infer<typeof ErrorReason>;

export function reasonAllowed(code: ErrorCode, reason: ErrorReason): boolean {
  const allowed = (ERROR_REASONS as Partial<Record<ErrorCode, readonly string[]>>)[code];
  return allowed?.includes(reason) ?? false;
}

const MESSAGE_MAX = 500;

export const CommanderErrorShape = z.object({
  code: ErrorCode,
  message: z.string().max(MESSAGE_MAX),
  retryable: z.boolean(),
  reason: ErrorReason.optional(),
}).strict().superRefine((shape, ctx) => {
  if (shape.reason !== undefined && !reasonAllowed(shape.code, shape.reason)) {
    ctx.addIssue({ code: "custom", path: ["reason"], message: "reason is not allowed for this code" });
  }
});
export type CommanderErrorShape = z.infer<typeof CommanderErrorShape>;

export class CommanderError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly reason: ErrorReason | undefined;

  /** Pass a safe message without underlying provider details or file contents. */
  constructor(code: ErrorCode, message: string, retryable = false, reason?: ErrorReason) {
    super(message);
    this.name = "CommanderError";
    this.code = code;
    this.retryable = retryable;
    this.reason = reason;
  }

  toShape(): CommanderErrorShape {
    const boundary = this.message.slice(MESSAGE_MAX - 1, MESSAGE_MAX + 1);
    const splitsPair = /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(boundary);
    const limit = splitsPair ? MESSAGE_MAX - 1 : MESSAGE_MAX;
    return {
      code: this.code,
      message: this.message.slice(0, limit).toWellFormed(),
      retryable: this.retryable,
      ...(this.reason === undefined ? {} : { reason: this.reason }),
    };
  }
}

export function isCommanderError(error: unknown): error is CommanderError {
  return error instanceof CommanderError;
}

/**
 * What an agent is told for the pairs that carry a reason of their own (stage 2b): fixed text with no address, path, name
 * or version of the server. The owner's lines are in ui/archive-text.ts; an agent otherwise gets only the code.
 */
export const AGENT_REASON_TEXT: Readonly<Record<string, string>> = {
  "unsupported/smb1": "The server does not support SMB 3",
  "unsupported/name_not_representable": "The name cannot be used for this operation",
  "connection_failed/signature_required": "The server response was not signed",
  "consent_required/encryption_consent": "The profile needs the owner's consent",
  "connection_failed/tls_rejected": "The server's certificate was rejected",
  "changed_since_plan/version_unproven": "The version of the target could not be confirmed",
  "is_a_directory/not_empty": "The directory is not empty",
  "limit_exceeded/too_many_viewer_sessions": "Too many open viewer documents",
};
