import { writeAccess, type ConnectionProfile, type SecretInput } from "../../core/connection-profile.ts";
import { CommanderError } from "../../core/errors.ts";
import type { Endpoint } from "../../core/model.ts";
import { webdavMatrix } from "../../core/webdav-matrix.ts";
import type { ProtocolEntry } from "./protocol-registry.ts";
import { createWebdavChecker } from "./webdav-probe.ts";
import { createWebdavProvider, type WebdavProvider } from "./webdav-provider.ts";

/**
 * A WebDAV profile as a provider (S28). The provider re-reads the profile at every use, so the owner's probe and pin take
 * effect without a restart, and a profile that is gone offers no write. Nothing here reads the secret: the provider asks
 * for it when its first request goes out, and only the server process ever holds it.
 */
export function createWebdavEndpointProvider(input: {
  id: string;
  uuid: string;
  profile: Extract<ConnectionProfile, { protocol: "webdav" }>;
  profiles: { profile(uuid: string): ConnectionProfile | null; secret(uuid: string, signal: AbortSignal): Promise<SecretInput> };
}): WebdavProvider {
  const { id, uuid, profile, profiles } = input;
  const endpoint: Endpoint = {
    id: id as Endpoint["id"], provider: "webdav", label: profile.name.slice(0, 200), machine: `${profile.host}:${profile.port}`.slice(0, 200),
    hostId: null, readOnly: false, caseSensitive: true,
  };
  return createWebdavProvider({
    endpoint,
    config: { host: profile.host, port: profile.port, root: profile.root, username: profile.username, tlsPin: profile.tlsPin },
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

/** The WebDAV protocol as one registry entry. */
export const webdavProtocol: ProtocolEntry = {
  kind: "webdav",
  checker: createWebdavChecker(),
  createProvider({ id, uuid, profile, profiles }) {
    if ("config" in profile || profile.protocol !== "webdav") throw new CommanderError("internal", "A profile of another protocol");
    return createWebdavEndpointProvider({ id, uuid, profile, profiles });
  },
  capabilities: webdavMatrix,
};
