import { writeAccess, type ConnectionProfile, type SecretInput } from "../../core/connection-profile.ts";
import { CommanderError } from "../../core/errors.ts";
import type { Endpoint } from "../../core/model.ts";
import { s3Matrix } from "../../core/capability-matrix.ts";
import type { ProtocolEntry } from "./protocol-registry.ts";
import { createS3Checker } from "./s3-probe.ts";
import { createS3Provider, type S3Provider } from "./s3-provider.ts";

/**
 * An S3 profile as a provider (S27). The provider re-reads the profile at every use, so the owner's probe, consent and
 * pin take effect without a restart, and a profile that is gone offers no write. Nothing here reads the secret: the
 * provider asks for it when its first request goes out, and only the server process ever holds it.
 */
export function createS3EndpointProvider(input: {
  id: string;
  uuid: string;
  profile: Extract<ConnectionProfile, { protocol: "s3" }>;
  profiles: { profile(uuid: string): ConnectionProfile | null; secret(uuid: string, signal: AbortSignal): Promise<SecretInput> };
}): S3Provider {
  const { id, uuid, profile, profiles } = input;
  const endpoint: Endpoint = {
    id: id as Endpoint["id"], provider: "s3", label: profile.name.slice(0, 200), machine: `${profile.host}:${profile.port}`.slice(0, 200),
    hostId: null, readOnly: false, caseSensitive: true,
  };
  return createS3Provider({
    endpoint,
    config: { host: profile.host, port: profile.port, bucket: profile.bucket, region: profile.region, accessKeyId: profile.username, tlsPin: profile.tlsPin },
    async secret(signal) {
      // This provider was made for one target. If the profile now points elsewhere (or is gone), its old reference must not
      // open a connection with the new address's key: refused before the secret is read.
      if (profiles.profile(uuid)?.target !== profile.target) throw new CommanderError("changed_since_plan", "The connection target changed");
      const secret = await profiles.secret(uuid, signal);
      if (!("secretAccessKey" in secret)) throw new CommanderError("auth_failed", "The saved secret is missing", false, "credential_missing");
      return secret;
    },
    access(observed) {
      const current = profiles.profile(uuid);
      return current ? writeAccess(current, observed) : { state: "unverified", write: false, window: false, atomicReplace: false };
    },
  });
}

/** The S3 protocol as one registry entry. */
export const s3Protocol: ProtocolEntry = {
  kind: "s3",
  checker: createS3Checker(),
  createProvider({ id, uuid, profile, profiles }) {
    if ("config" in profile || profile.protocol !== "s3") throw new CommanderError("internal", "A profile of another protocol");
    return createS3EndpointProvider({ id, uuid, profile, profiles });
  },
  capabilities: s3Matrix,
};
