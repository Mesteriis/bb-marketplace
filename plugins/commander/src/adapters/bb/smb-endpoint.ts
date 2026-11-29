import { writeAccess, type ConnectionProfile, type SecretInput } from "../../core/connection-profile.ts";
import { smbMatrix } from "../../core/capability-matrix.ts";
import { CommanderError } from "../../core/errors.ts";
import type { Endpoint } from "../../core/model.ts";
import { checkHelperIntegrity } from "./archive-helper-integrity.ts";
import type { ProbeOutcome, ProfileChecker } from "./profile-ops.ts";
import type { ProtocolEntry } from "./protocol-registry.ts";
import { SmbHelperClient, type SmbHelperPort, type SmbHelperProcess } from "./smb-helper.ts";
import { createSmbProvider, type SmbProfile } from "./smb-provider.ts";

export const SMB_HELPER_VERSION = "0.1.0";
const RSS_LIMIT = 512 * 1024 * 1024;

/** What the host gives the SMB protocol: where the helper binary is, how to start it, how to read its memory. */
export interface SmbHost {
  binPath(): Promise<string | null>;
  spawn(command: string, args: string[], options: { env: Record<string, string> }): SmbHelperProcess;
  readRss(pid: number): Promise<number | null>;
}

/** A helper whose binary is found when it starts; the checksum check runs inside, before every spawn. */
function lazyHelper(host: SmbHost): SmbHelperPort {
  let inner: SmbHelperClient | null = null;
  return {
    get alive() { return inner?.alive ?? false; },
    async start() {
      const binPath = await host.binPath();
      if (binPath === null) throw new CommanderError("unsupported", "SMB is unavailable: no helper for this platform", false, "archives_unavailable");
      inner = new SmbHelperClient({
        binPath, helperVersion: SMB_HELPER_VERSION, platform: process.platform, arch: process.arch, spawn: host.spawn,
        integrity: checkHelperIntegrity, rssLimitBytes: RSS_LIMIT, readRss: host.readRss,
      });
      await inner.start();
    },
    request(body, options) {
      if (!inner) return Promise.reject(new CommanderError("internal", "The SMB helper is not started", true, "helper_crashed"));
      return inner.request(body, options);
    },
    close: () => inner?.close() ?? Promise.resolve(),
  };
}

type Profiles = { profile(uuid: string): ConnectionProfile | null; secret(uuid: string, signal: AbortSignal): Promise<SecretInput> };

function passwordBytes(secret: SecretInput): Uint8Array {
  if (!("password" in secret)) throw new CommanderError("auth_failed", "The saved secret is missing", false, "credential_missing");
  return new TextEncoder().encode(secret.password);
}

export function createSmbEndpointProvider(host: SmbHost, input: { id: string; uuid: string; profile: SmbProfile; profiles: Profiles }) {
  const { id, uuid, profile, profiles } = input;
  const endpoint: Endpoint = {
    id: id as Endpoint["id"], provider: "smb", label: profile.name.slice(0, 200), machine: `${profile.host}:${profile.port}`.slice(0, 200),
    hostId: null, readOnly: false, caseSensitive: false,
  };
  return createSmbProvider({
    endpoint, profile,
    beforeConnect() {
      // Made for one target: a profile that now points elsewhere (or is gone) must not send its old reference's password there.
      if (profiles.profile(uuid)?.target !== profile.target) throw new CommanderError("changed_since_plan", "The connection target changed");
    },
    async secret() {
      if (profiles.profile(uuid)?.target !== profile.target) throw new CommanderError("changed_since_plan", "The connection target changed");
      return passwordBytes(await profiles.secret(uuid, new AbortController().signal));
    },
    helper: () => lazyHelper(host),
    access() {
      const current = profiles.profile(uuid);
      return current ? writeAccess(current) : { state: "unverified", write: false, window: false, atomicReplace: false };
    },
  });
}

/** The owner's check of an SMB profile: the write probe of the provider, nothing else is written. */
export function createSmbChecker(host: SmbHost): ProfileChecker {
  return {
    supports: (protocol) => protocol === "smb",
    probeNames: (_protocol, probeKey) => [`${probeKey}.part`],
    async probe({ profile, secret, probeKey, signal }): Promise<ProbeOutcome> {
      if (profile.protocol !== "smb") throw new CommanderError("unsupported", "The server cannot do this operation");
      // The SMB check always writes trial files: the key is the mark the owner confirmed first.
      if (probeKey === null) throw new CommanderError("internal", "The SMB check needs a probe name");
      if (secret === null || !("password" in secret)) throw new CommanderError("auth_failed", "The saved secret is missing", false, "credential_missing");
      const provider = createSmbProvider({
        endpoint: { id: `smb:${profile.id}` as Endpoint["id"], provider: "smb", label: "probe", machine: "probe", hostId: null, readOnly: false, caseSensitive: false },
        profile, secret: async () => passwordBytes(secret), helper: () => lazyHelper(host),
      });
      const steps: ProbeOutcome["steps"] = [{ id: "connect", ok: true }];
      try {
        const outcome = await provider.probeWrite({ probeKey }, signal);
        steps.push({ id: "atomic_create", ok: outcome.atomicCreate }, { id: "atomic_replace", ok: outcome.atomicReplace }, { id: "keeps_time", ok: outcome.keepsTime });
        const clean = outcome.leftovers.length === 0;
        steps.push({ id: "cleanup", ok: clean });
        return {
          tls: null, steps, cleanup: clean ? "removed" : "left", ...(clean ? {} : { extraMarks: outcome.leftovers.filter((path) => path.endsWith(".part")).map((path) => path.slice(1)) }),
          observed: { server: null, etag: null, atomicCreate: outcome.atomicCreate, atomicReplace: outcome.atomicReplace, versioning: null, keepsTime: outcome.keepsTime },
        };
      } finally {
        await provider.close();
      }
    },
  };
}

/** The SMB protocol as one registry entry. */
export function createSmbProtocol(host: SmbHost): ProtocolEntry {
  return {
    kind: "smb",
    checker: createSmbChecker(host),
    createProvider({ id, uuid, profile, profiles }) {
      if (profile.protocol !== "smb") throw new CommanderError("internal", "A profile of another protocol");
      return createSmbEndpointProvider(host, { id, uuid, profile, profiles });
    },
    capabilities: smbMatrix,
  };
}
