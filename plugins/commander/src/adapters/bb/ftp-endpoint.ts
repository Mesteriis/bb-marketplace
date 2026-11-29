import { writeAccess, type ConnectionProfile, type SecretInput } from "../../core/connection-profile.ts";
import { ftpMatrix } from "../../core/ftp-matrix.ts";
import { CommanderError } from "../../core/errors.ts";
import type { Endpoint } from "../../core/model.ts";
import { createFtpChecker, ftpConfigOf } from "./ftp-probe.ts";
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
}): FtpProvider {
  const { id, uuid, profile, profiles } = input;
  const endpoint: Endpoint = {
    id: id as Endpoint["id"], provider: "ftp", label: profile.name.slice(0, 200), machine: `${profile.host}:${profile.port}`.slice(0, 200),
    hostId: null, readOnly: false, caseSensitive: true,
  };
  return createFtpProvider({
    endpoint,
    config: ftpConfigOf(profile),
    ...(input.unproven ? { unproven: input.unproven } : {}),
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

/** The key-value storage of the plugin (the part the marks need): rows by key, listed by prefix (marks are never deleted). */
export interface MarkStorage {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  list(prefix?: string): Promise<string[]>;
}

/**
 * The marks of unconfirmed copy times of one target: ONE row per file, `ftp-unproven:<target>:<id>`. Providers of the same target
 * write different rows, so none can erase another's mark, and there is no set to grow past a limit.
 */
export function markStore(storage: MarkStorage, target: string): UnprovenStore {
  const prefix = `ftp-unproven:${target}:`;
  return {
    async get(id) {
      const value = await storage.get(prefix + id);
      return typeof value === "string" ? value : undefined;
    },
    set: (id, value) => storage.set(prefix + id, value),
    async all() {
      const keys = await storage.list(prefix);
      const rows: { id: string; value: string }[] = [];
      for (const key of keys) {
        const value = await storage.get(key);
        if (typeof value === "string") rows.push({ id: key.slice(prefix.length), value });
      }
      return rows;
    },
    async ids() {
      return new Set((await storage.list(prefix)).map((key) => key.slice(prefix.length)));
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
      if (profile.protocol !== "ftp") throw new CommanderError("internal", "A profile of another protocol");
      return createFtpEndpointProvider({ id, uuid, profile, profiles, ...(storage ? { unproven: markStore(storage, profile.target) } : {}) });
    },
    capabilities: ftpMatrix,
  };
}

export const ftpProtocol: ProtocolEntry = createFtpProtocol();
