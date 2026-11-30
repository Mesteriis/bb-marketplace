import type { ExtensionInspection, ExtensionRecoveryStatus, ExtensionSource, InstalledExtension } from "../core/wire/rpc.ts";
import { extensionText as t } from "./strings.ts";

export interface ExtensionActions {
  list(): Promise<{ extensions: InstalledExtension[]; recovery: ExtensionRecoveryStatus }>;
  enable(id: string): Promise<InstalledExtension>;
  disable(id: string): Promise<InstalledExtension>;
  remove(id: string): Promise<unknown>;
  rollback(id: string): Promise<InstalledExtension>;
  journal(id: string): Promise<{
    lines: { version: string; source: string; text: string }[];
    recovery: ExtensionRecoveryStatus;
  }>;
  inspectSource(source: ExtensionSource): Promise<ExtensionInspection>;
  install(token: string): Promise<InstalledExtension>;
  update(id: string, token: string): Promise<InstalledExtension>;
  confirmModified(id: string, reviewDigest: string): Promise<InstalledExtension>;
  retryRecovery(): Promise<{ recovery: ExtensionRecoveryStatus }>;
}

function errorDetail(error: unknown): object | null {
  if (error instanceof Error) {
    try {
      const detail: unknown = JSON.parse(error.message);
      return typeof detail === "object" ? detail : null;
    } catch { return null; }
  }
  return typeof error === "object" ? error : null;
}

export function extensionProblem(error: unknown): string {
  const detail = errorDetail(error);
  if (!detail) return t.actionError;
  const code = "code" in detail ? detail.code : undefined;
  const reason = "reason" in detail ? detail.reason : undefined;
  const message = "message" in detail && typeof detail.message === "string" ? detail.message : "";
  if (reason === "store_busy") return t.storeBusy;
  if (reason === "modified") return t.reviewChanged;
  if (reason === "too_many_extension_inspections") return t.tooManyInspections;
  if (code === "not_found") {
    if (message === "Extension inspection is expired or unavailable") return t.inspectionExpired;
    if (message === "Extension package source was not found") return t.sourceMissing;
  }
  if (code === "limit_exceeded") return t.refusals.limit;
  if (code === "already_exists") {
    return message.startsWith("Provider kind") ? t.refusals.kind : t.refusals.duplicate;
  }
  if (code === "invalid_archive" || code === "invalid_path") {
    if (/^(?:Invalid extension manifest|Extension manifest is missing)/.test(message)) return t.refusals.manifest;
    if (/^Extension (?:directory|file|byte) limit exceeded/.test(message)) return t.refusals.limit;
    if (message.includes("binary for this platform")) return t.refusals.platform;
    if (message.toLowerCase().includes("symlink")) return t.refusals.symlink;
    if (reason === "bad_range" || message.toLowerCase().includes("path")) return t.refusals.path;
  }
  return t.actionError;
}
