import type { ConnectionProfile, NetworkProtocol, SecretInput } from "../../core/connection-profile.ts";
import type { MatrixBuilder } from "../../core/capability-matrix.ts";
import { CommanderError } from "../../core/errors.ts";
import type { ResourcePath } from "../../core/path.ts";
import type { FileProvider } from "../../core/provider.ts";
import type { ProfileChecker } from "./profile-ops.ts";

/**
 * The network protocols that have a provider (stage 2b, tasks 9–12). A protocol is one entry; nothing else in the plugin
 * branches on a protocol's name: the endpoint layer builds and drops connections through `createProvider`, the owner's
 * "check connection" goes through the multiplexed `checker`, and the profile's capability matrix comes from `capabilities`.
 * A protocol that is not registered answers `unsupported` everywhere, before any connection and any secret read.
 */
export interface ProtocolConnection extends FileProvider {
  /** Drops what the connection holds; the provider refuses every later call. */
  close(): void;
}

export interface ProtocolEnvironment {
  /** The endpoint id (`<protocol>:<uuid>`) and the profile's uuid. */
  id: string;
  uuid: string;
  profile: ConnectionProfile;
  /** Fresh reads of the profile (the owner's probe, consent and pin take effect without a restart) and of its secret. */
  profiles: { profile(uuid: string): ConnectionProfile | null; secret(uuid: string, signal: AbortSignal): Promise<SecretInput> };
}

export interface ProtocolEntry {
  kind: NetworkProtocol;
  /**
   * The owner's check of a profile (`profile_test`). It may write a trial object (S3, WebDAV) or none at all (FTP: connect,
   * pin on both channels, sign in, FEAT/MDTM/MFMT/EPSV, list the root); the outcome says what was and was not proven, and a
   * server that proved no atomic create gives `atomicCreate: false` ("writes only with the owner's check window").
   */
  checker: Pick<ProfileChecker, "probe" | "probeNames">;
  /** False for a check that writes no trial object (default true): it needs no confirmed path and leaves no mark. */
  writesTrial?: boolean;
  createProvider(environment: ProtocolEnvironment): ProtocolConnection;
  /** What the matrix screen shows for this protocol: the single source, built into the profile view the owner's screen receives. */
  capabilities: MatrixBuilder;
  /** The directory the panels open in (default: the root of the profile). */
  home?(profile: ConnectionProfile): ResourcePath;
}

export interface ProtocolRegistry {
  has(kind: string): boolean;
  get(kind: string): ProtocolEntry | undefined;
  readonly kinds: readonly NetworkProtocol[];
  /** The checker the profile operations use: supports/probe, routed by the profile's protocol. */
  readonly checker: ProfileChecker;
}

const unsupported = () => new CommanderError("unsupported", "The server cannot do this operation");

export function createProtocolRegistry(entries: readonly ProtocolEntry[] = []): ProtocolRegistry {
  const byKind = new Map<string, ProtocolEntry>();
  for (const entry of entries) {
    if (byKind.has(entry.kind)) throw new CommanderError("internal", "A protocol is registered twice");
    byKind.set(entry.kind, entry);
  }
  return {
    has: (kind) => byKind.has(kind),
    get: (kind) => byKind.get(kind),
    kinds: [...byKind.keys()] as NetworkProtocol[],
    checker: {
      supports: (protocol) => byKind.has(protocol),
      writesTrial: (protocol) => byKind.get(protocol)?.writesTrial !== false,
      probeNames: (protocol, probeKey) => byKind.get(protocol)?.checker.probeNames?.(protocol, probeKey) ?? [],
      async probe(input) {
        const entry = byKind.get(input.profile.protocol);
        if (!entry) throw unsupported();
        return entry.checker.probe(input);
      },
    },
  };
}
