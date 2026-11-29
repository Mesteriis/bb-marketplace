import { writeAccess, type ConnectionProfile, type SecretInput } from "../../core/connection-profile.ts";
import { MATRIX_BUILDERS } from "../../core/capability-matrix.ts";
import { CommanderError } from "../../core/errors.ts";
import type { Endpoint } from "../../core/model.ts";
import { createFtpChecker, ftpConfigOf } from "./ftp-probe.ts";
import { createFtpProvider, type FtpProvider } from "./ftp-provider.ts";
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
}): FtpProvider {
  const { id, uuid, profile, profiles } = input;
  const endpoint: Endpoint = {
    id: id as Endpoint["id"], provider: "ftp", label: profile.name.slice(0, 200), machine: `${profile.host}:${profile.port}`.slice(0, 200),
    hostId: null, readOnly: false, caseSensitive: true,
  };
  return createFtpProvider({
    endpoint,
    config: ftpConfigOf(profile),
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

/** The FTP protocol as one registry entry. */
export const ftpProtocol: ProtocolEntry = {
  kind: "ftp",
  checker: createFtpChecker(),
  createProvider({ id, uuid, profile, profiles }) {
    if (profile.protocol !== "ftp") throw new CommanderError("internal", "A profile of another protocol");
    return createFtpEndpointProvider({ id, uuid, profile, profiles });
  },
  capabilities: MATRIX_BUILDERS.ftp!,
};
