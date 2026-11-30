import { writeAccess, type ConnectionProfile, type SecretInput } from "../../core/connection-profile.ts";
import { ftpMatrix } from "../../core/ftp-matrix.ts";
import { CommanderError } from "../../core/errors.ts";
import type { Endpoint } from "../../core/model.ts";
import { createFtpChecker, ftpConfigOf } from "./ftp-probe.ts";
import type { FtpHooks } from "./ftp-session.ts";
import { createFtpProvider, type FtpProvider, type UnprovenStore } from "./ftp-provider.ts";
import type { ProtocolEntry } from "./protocol-registry.ts";

/**
 * An FTP profile as a provider (S30). The provider re-reads the profile at every use, so the owner's consent takes effect
 * without a restart, and a profile that is gone offers no write. Nothing here reads the secret: the provider asks for it when
 * it opens a connection, and only the server process ever holds it.
 */
export function createFtpEndpointProvider(input: {
  id: string;
  uuid: string;
  profile: Extract<ConnectionProfile, { protocol: "ftp" }>;
  profiles: { profile(uuid: string): ConnectionProfile | null; secret(uuid: string, signal: AbortSignal): Promise<SecretInput> };
  unproven?: UnprovenStore;
  /** Test seam: passed to the provider. */
  hooks?: FtpHooks;
}): FtpProvider {
  const { id, uuid, profile, profiles } = input;
  const endpoint: Endpoint = {
    id: id as Endpoint["id"], provider: "ftp", label: profile.name.slice(0, 200), machine: `${profile.host}:${profile.port}`.slice(0, 200),
    hostId: null, readOnly: false, caseSensitive: true,
  };
  return createFtpProvider({
    endpoint,
    config: ftpConfigOf(profile),
    // One lock per SERVER: profiles with different roots on it can reach the same files.
    lockKey: serverKey(profile),
    ...(input.unproven ? { unproven: input.unproven } : {}),
    ...(input.hooks ? { hooks: input.hooks } : {}),
    async secret(signal) {
      // This provider was made for one target. If the profile now points elsewhere (or is gone), its old reference must not
      // open a connection with the new address's password: refused before the secret is read.
      if (profiles.profile(uuid)?.target !== profile.target) throw new CommanderError("changed_since_plan", "The connection target changed");
      const secret = await profiles.secret(uuid, signal);
      if (!("password" in secret)) throw new CommanderError("auth_failed", "The saved secret is missing", false, "credential_missing");
      return secret;
    },
    access(observed) {
      const current = profiles.profile(uuid);
      return current ? writeAccess(current, observed) : { state: "unverified", write: false, window: false, atomicReplace: false };
    },
  });
}

/** One name for a SERVER, whatever the profile's root: the lock and the marks are shared by every profile that can reach the same files. */
export const serverKey = (profile: { host: string; port: number }) => `${profile.host.toLowerCase()}:${profile.port}`;

/** The key-value storage of the plugin (the part the marks need): rows by key, listed by prefix (marks are never deleted). */
export interface MarkStorage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  list(prefix?: string): Promise<string[]>;
}

/**
 * The marks of unconfirmed copy times of one target: one row per path AND fingerprint, `ftp-unproven:<target>:<path>:<fingerprint>`.
 * The paths in the rows are FULL server paths (root and relative path), so profiles with other roots on the same server see the same marks. A provider only ever adds a row, so none can replace or erase another's, and a path can carry several.
 */
export function markStore(storage: MarkStorage, target: string): UnprovenStore {
  const prefix = `ftp-unproven:${target}:`;
  return {
    async has(pathId, fingerprintId) {
      return typeof await storage.get(`${prefix}${pathId}:${fingerprintId}`) === "string";
    },
    add: (pathId, fingerprintId, value) => storage.set(`${prefix}${pathId}:${fingerprintId}`, value),
    async all() {
      const rows: { value: string }[] = [];
      for (const key of await storage.list(prefix)) {
        const value = await storage.get(key);
        if (typeof value === "string") rows.push({ value });
      }
      return rows;
    },
  };
}

/** The FTP protocol as one registry entry; `storage` keeps the marks of unconfirmed times between runs. */
export function createFtpProtocol(storage?: MarkStorage): ProtocolEntry {
  return {
    kind: "ftp",
    checker: createFtpChecker(),
    // The check connects, signs in and lists: no trial object, so no confirmed path and no probe mark.
    writesTrial: false,
    createProvider({ id, uuid, profile, profiles }) {
      if ("config" in profile || profile.protocol !== "ftp") throw new CommanderError("internal", "A profile of another protocol");
      return createFtpEndpointProvider({ id, uuid, profile, profiles, ...(storage ? { unproven: markStore(storage, serverKey(profile)) } : {}) });
    },
    capabilities: ftpMatrix,
  };
}

export const ftpProtocol: ProtocolEntry = createFtpProtocol();
