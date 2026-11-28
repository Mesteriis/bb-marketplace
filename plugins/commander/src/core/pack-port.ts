import type { Fingerprint, ResourceRef } from "./model.ts";
import type { ResourcePath } from "./path.ts";
import type { FileProvider } from "./provider.ts";

/** The endpoint under which a pack job reads its finished archive before publishing it (S14b). */
export const PACK_STAGING_ENDPOINT = "host:commander-pack-staging";

export interface PackStageEntry {
  /** The name inside the archive; a directory has no trailing slash. */
  name: string;
  kind: "file" | "dir";
  source: ResourceRef;
  fingerprint: Fingerprint;
}

/** The archive built in a private file, readable through a provider. Its content never changes. */
export interface StagedArchive {
  /** Serves `path` as one regular file; its endpoint id is PACK_STAGING_ENDPOINT. */
  provider: FileProvider;
  path: ResourcePath;
  /** Size, mtime and SHA-256 of the staged file. */
  fingerprint: Fingerprint & { sha256: string };
  /** Removes the staging file. Called once, whatever the outcome. */
  dispose(): Promise<void>;
}

/** Builds archives for the runner. The adapter implements it with the archive helper; the core stays host-free. */
export interface PackPort {
  stage(request: { jobId: string; format: "zip" | "tar"; entries: PackStageEntry[] }, signal: AbortSignal): Promise<StagedArchive>;
}
