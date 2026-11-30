import { profileAddress } from "../../core/connection-profile.ts";
import { AsyncLocalStorage } from "node:async_hooks";
// S16
import { EDIT_SNAPSHOT_ENDPOINT } from "../../core/edit-session.ts";
import { experimental_PluginRpcCallError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { CommanderError } from "../../core/errors.ts";
import { EndpointId, type Endpoint } from "../../core/model.ts";
import { NameSegment, ResourcePath } from "../../core/path.ts";
import type { FileProvider } from "../../core/provider.ts";
import { HostFsContract } from "../../core/wire/host-fs.ts";
import { sftpFastMethods } from "./sftp-fast-wire.ts";
import { SFTP_REFUSALS, SftpRefusal, type RemoteHubPort, type SftpInput, type SftpMethodName, type SftpOutput, type SftpRefusalCode } from "../../core/wire/remote-hub-sftp.ts";
import type { EndpointView } from "../../core/wire/rpc.ts";
import type { ConnectionProfile, SecretInput } from "../../core/connection-profile.ts";
import type { ProfileEndpoint } from "./profile-ops.ts";
import { ExtensionProtocol } from "../../core/protocol-kind.ts";
import { extensionFailed } from "./extension-process.ts";
import { createProtocolRegistry, type ProtocolConnection, type ProtocolRegistry } from "./protocol-registry.ts";
import { createLocalProvider, translateHostFsError } from "./local-provider.ts";
import { createSftpProvider, type SftpProvider } from "./sftp-provider.ts";
import type { ArchiveManager } from "./archive-manager.ts";
import { z } from "zod";

const remoteId = "makosh-remote-hub";
const bounded = (label: string) => label.slice(0, 200).toWellFormed();
const methods: { [M in SftpMethodName]: { output: z.ZodType<SftpOutput<M>> } } = sftpFastMethods;

/**
 * The Remote Hub refusal code inside a failed `callRpc`, or null for a transport failure.
 * BB 0.50.1 throws the SDK client's BbHttpError ("HTTP 403: host_key_unknown: …", code = the refusal
 * class); newer SDKs throw experimental_PluginRpcCallError ("host_key_unknown: …"). Both carry the
 * refusal class in `code`, which must match the class the contract gives that refusal.
 */
export function remoteHubRefusal(error: unknown): SftpRefusalCode | null {
  let code: unknown;
  let message: unknown;
  if (error instanceof experimental_PluginRpcCallError) {
    ({ code, message } = error);
  } else if (error instanceof Error && error.name === "BbHttpError") {
    code = Reflect.get(error, "code");
    message = error.message.replace(/^HTTP \d{3}: /, "");
  }
  if (typeof code !== "string" || typeof message !== "string") return null;
  // The refusal code is the text before the first ": "; without that exact separator it is not a refusal.
  const end = message.indexOf(": ");
  if (end <= 0) return null;
  const key = message.slice(0, end);
  if (!Object.hasOwn(SFTP_REFUSALS, key)) return null;
  return SFTP_REFUSALS[key as SftpRefusalCode] === code ? key as SftpRefusalCode : null;
}

const SIGN_IN_REFUSALS: ReadonlySet<SftpRefusalCode> = new Set<SftpRefusalCode>([
  "agent_unavailable", "keychain_locked", "keychain_unavailable", "keychain_needs_approval", "credential_missing", "auth_failed",
]);

/** The network profiles (S24) as endpoints. They have no provider yet: a protocol's provider arrives with its own task. */
export interface ProfileEndpoints {
  views(): ProfileEndpoint[];
  has(id: string): boolean;
  /** The stored profile by its uuid, and its secret (read only inside the server, when a provider sends its first request). */
  profile?(uuid: string): ConnectionProfile | null;
  secret?(uuid: string, signal: AbortSignal, expectedTarget?: string): Promise<SecretInput>;
  /** The protocols that have a provider; none by default. */
  registry?: ProtocolRegistry;
}

export function createEndpoints(bb: BbPluginApi, archives: () => ArchiveManager | null = () => null, profiles: ProfileEndpoints = { views: () => [], has: () => false }) {
  const hostFs = bb.hosts.experimental_client({ contract: HostFsContract });
  const remote: RemoteHubPort = {
    async call<M extends SftpMethodName>(method: M, input: SftpInput<M>, signal: AbortSignal) {
      try {
        return await bb.sdk.plugins.callRpc({
          pluginId: remoteId, method, input, outputSchema: methods[method].output, signal,
        });
      } catch (error) {
        const refused = remoteHubRefusal(error);
        if (refused !== null) throw new SftpRefusal(refused);
        throw new CommanderError("connection_failed", "Remote Hub request failed", true);
      }
    },
  };

  const hosts = new Map<string, { home: ResourcePath; provider: FileProvider }>();
  // S26: what each host said about its own file names, so the endpoint list does not guess (the default was `false`).
  const hostCase = new Map<string, boolean>();
  // S26 repair 4: hosts that are known but not reachable now. They are not listed, but they are not "deleted" either:
  // preparing or using one is a retryable connection_failed, so a job over it waits instead of failing or turning unknown.
  const offline = new Set<string>();
  const hostOffline = () => new CommanderError("connection_failed", "The host is offline", true, "host_offline");
  const sftp = new Map<string, { provider: SftpProvider; home: ResourcePath; closing?: Promise<void> }>();
  const loadingSftp = new Map<string, Promise<void>>();
  // Network profiles by endpoint id, each with the settings it was made for (a changed pin, secret or address builds a new one).
  const registry = profiles.registry ?? createProtocolRegistry();
  const network = new Map<string, { provider: ProtocolConnection; settings: string; revision?: string; home: ResourcePath }>();
  const connections = new AsyncLocalStorage<typeof network>();
  const closing = new AbortController();
  let closed = false;

  /** `probe: false` (endpoint preparation) lists without asking any host anything: preparing a profile endpoint makes no host call. */
  async function list(signal: AbortSignal, probe = true) {
    const [machines, result] = await Promise.all([
      bb.sdk.hosts.list(),
      remote.call("hub_sftp_profiles", {}, signal).catch(() => ({ profiles: [] })),
    ]);
    signal.throwIfAborted();
    const endpoints: z.infer<typeof EndpointView>[] = [];
    // S26 (ADR 0003 section 7): a machine that is disconnected, or not in the active lifecycle phase (suspended, creating,
    // removing), is not offered: a call to it only fails. When it returns it is listed again.
    const wanted = machines.filter((host) => {
      const id = "host:" + host.id;
      return id !== EDIT_SNAPSHOT_ENDPOINT && EndpointId.safeParse(id).success
        && host.status !== "disconnected" && (host.lifecycle?.phase ?? "active") === "active";
    });
    // A host that has not said yet is asked once; a silent or failing one is listed as case-insensitive
    // (the safe assumption for conflicts) and asked again the next time.
    await Promise.all(wanted.filter((host) => probe && !hostCase.has(host.id)).map(async (host) => {
      try {
        const home = await hostFs.call("home", {}, { hostId: host.id, signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) });
        hostCase.set(host.id, home.caseSensitive);
      } catch {
        // Unreachable now: the view below falls back to the safe default.
      }
    }));
    signal.throwIfAborted();
    for (const host of wanted) {
      const id = "host:" + host.id;
      const name = bounded(host.name);
      endpoints.push({
        id, provider: "local", hostId: host.id, label: name, machine: name, readOnly: false,
        caseSensitive: hosts.get(id)?.provider.endpoint.caseSensitive ?? hostCase.get(host.id) ?? false,
      });
    }
    for (const profile of result.profiles) {
      endpoints.push({
        id: "sftp:" + profile.id, provider: "sftp", hostId: null, label: bounded(profile.name),
        machine: bounded(profile.host + ":" + profile.port), readOnly: profile.level !== "write" || profile.consent !== "granted",
        caseSensitive: true, consent: profile.consent,
      });
    }
    for (const endpoint of archives()?.views() ?? []) endpoints.push({ ...endpoint });
    for (const endpoint of profiles.views()) endpoints.push({ ...endpoint });
    return endpoints;
  }

  async function prepare(ids: Iterable<string>, signal: AbortSignal) {
    const wanted = new Set(ids);
    if (!wanted.size) return;
    // An archive that is not open is never copied by a plain request: the owner estimates and confirms first
    // (archive_resume). The refusal names the element, it is not swallowed.
    for (const id of [...wanted].filter((item) => item.startsWith("archive:"))) {
      wanted.delete(id);
      const manager = archives();
      if (!manager) throw new CommanderError("not_found", "Archives are unavailable");
      manager.provider(id.slice("archive:".length));
    }
    if (!wanted.size) return;
    const endpoints = await list(signal, false);
    await Promise.all([...wanted].map(async (id) => {
      if (closed) throw new CommanderError("cancelled", "Commander is stopping");
      const view = endpoints.find((candidate) => candidate.id === id);
      if (!view) {
        if (id.startsWith("host:") && (await bb.sdk.hosts.list()).some((machine) => "host:" + machine.id === id)) {
          offline.add(id);
          throw hostOffline();
        }
        throw new CommanderError("not_found", "Endpoint is unavailable");
      }
      const { consent, provider, ...rest } = view;
      if (ExtensionProtocol.safeParse(provider).success || registry.has(provider)) {
        prepareNetwork(id, provider);
        return;
      }
      // A network profile of a protocol that is not registered: an honest refusal, with no connection and no secret read.
      if (provider !== "sftp" && provider !== "local" && provider !== "archive") {
        throw new CommanderError("unsupported", "The server cannot do this operation");
      }
      const endpoint: Endpoint = { ...rest, provider };
      if (provider === "sftp") {
        if (consent !== "granted") throw new CommanderError("consent_required", "Remote Hub access is required");
        await prepareSftp(endpoint, signal);
        return;
      }
      let home;
      try {
        home = await hostFs.call("home", {}, { hostId: endpoint.hostId!, signal });
      } catch (error) {
        const failure = translateHostFsError("home", error, signal);
        if (failure.code === "connection_failed") offline.add(id);
        throw failure;
      }
      offline.delete(id);
      hostCase.set(endpoint.hostId!, home.caseSensitive);
      hosts.set(id, { home: home.path, provider: createLocalProvider({ ...endpoint, caseSensitive: home.caseSensitive }, hostFs) });
    }));
  }

  /** No request is made and no secret is read here: the provider reads its secret when its first request goes out. */
  function prepareNetwork(id: string, kind: string) {
    const scoped = ExtensionProtocol.safeParse(kind).success ? connections.getStore() : undefined;
    const retained = scoped?.get(id);
    if (retained) return retained;
    const cache = scoped ?? network;
    const uuid = id.slice(kind.length + 1);
    const profile = profiles.profile?.(uuid);
    const entry = registry.get(kind);
    if (!profile || profile.protocol !== kind || !profiles.secret) throw new CommanderError("not_found", "Endpoint is unavailable");
    if ("config" in profile) {
      const extension = entry?.extension;
      if (!extension || extension.id !== profile.extensionId) throw extensionFailed("disabled");
      if (extension.state !== "enabled") throw extensionFailed(extension.state);
      if (profileAddress(profile) !== (extension.address ?? "network")) throw extensionFailed("incompatible");
    }
    if (!entry) throw new CommanderError("not_found", "Endpoint is unavailable");
    const settings = JSON.stringify({ ...profile, probe: null });
    const revision = entry.extension?.version;
    const current = cache.get(id);
    if (current?.settings === settings && current.revision === revision) return current;
    if (current?.settings === settings && current.provider.retire) current.provider.retire();
    else current?.provider.close();
    const connection = {
      settings, revision, home: entry.home?.(profile) ?? { segments: [] },
      provider: entry.createProvider({ id, uuid, profile, ...(scoped ? { lease: "job" } : {}), profiles: { profile: profiles.profile!, secret: profiles.secret } }),
    };
    cache.set(id, connection);
    return connection;
  }

  async function prepareSftp(endpoint: Endpoint, signal: AbortSignal) {
    while (sftp.get(endpoint.id)?.provider.endpoint.readOnly !== endpoint.readOnly) {
      signal.throwIfAborted();
      closing.signal.throwIfAborted();
      let task = loadingSftp.get(endpoint.id);
      if (!task) {
        // The shared load is registered before invoking the transport. One
        // caller dropping its request cannot abort another caller's load.
        const loadSignal = AbortSignal.any([closing.signal, AbortSignal.timeout(15_000)]);
        task = Promise.resolve().then(() => loadSftp(endpoint, loadSignal)).finally(() => {
          loadingSftp.delete(endpoint.id);
        });
        loadingSftp.set(endpoint.id, task);
      }
      await task;
    }
    signal.throwIfAborted();
  }

  async function loadSftp(endpoint: Endpoint, signal: AbortSignal) {
    const profileId = endpoint.id.slice(5);
    let home: ResourcePath;
    try {
      const { channelId } = await remote.call("hub_sftp_open", { profileId }, signal);
      try {
        const result = await remote.call("hub_sftp_op", { channelId, op: "realpath", path: { text: "." } }, signal);
        if (result.op !== "realpath") throw new Error("Unexpected response");
        const path = "text" in result.path ? Buffer.from(result.path.text) : Buffer.from(result.path.bytes, "base64");
        if (path[0] !== 47) throw new Error("Expected an absolute path");
        const segments = path.toString("latin1").split("/").slice(1).filter(Boolean).map((part) => {
          const bytes = Buffer.from(part, "latin1");
          const text = bytes.toString("utf8");
          return NameSegment.parse(Buffer.from(text).equals(bytes) ? { t: text } : { b: bytes.toString("base64") });
        });
        home = ResourcePath.parse({ segments });
      } finally {
        await remote.call("hub_sftp_close", { channelId }, AbortSignal.timeout(5000)).catch(() => {});
      }
    } catch (error) {
      if (error instanceof SftpRefusal) {
        if (error.code === "host_key_unknown" || error.code === "host_key_changed") {
          throw new CommanderError("host_key_rejected", "Remote Hub did not trust the host key");
        }
        if (error.code === "permission_denied" || error.code === "consent_revoked" || error.code === "consent_required") {
          throw new CommanderError("consent_required", "Remote Hub did not grant access");
        }
        // The same refusals the provider reports as a failed sign-in; the server or the Keychain said no, retrying will not help.
        // The profile cannot be used as an SFTP endpoint (unfinished, gone, or not SFTP): the provider calls this unsupported, final.
        if (error.code === "profile_needs_config" || error.code === "profile_not_found" || error.code === "profile_not_sftp") {
          throw new CommanderError("unsupported", "The server cannot do this operation");
        }
        if (SIGN_IN_REFUSALS.has(error.code)) {
          throw new CommanderError("auth_failed", "Sign-in to the SFTP server failed");
        }
      }
      throw new CommanderError("connection_failed", "SFTP home directory is unavailable", true);
    }
    signal.throwIfAborted();
    const previous = sftp.get(endpoint.id);
    const closing = previous?.provider.close().catch(() => {});
    sftp.set(endpoint.id, { home, provider: createSftpProvider({ endpoint, port: remote, profileId }), closing });
  }

  return {
    list, prepare, remote,
    async withConnections(run: () => Promise<void>) {
      const scope: typeof network = new Map();
      try { await connections.run(scope, run); }
      finally {
        for (const { provider } of scope.values()) provider.close();
        scope.clear();
      }
    },
    refreshExtensionConnections() {
      for (const [id, entry] of network) {
        const kind = id.split(":", 1)[0];
        if (!ExtensionProtocol.safeParse(kind).success) continue;
        try { prepareNetwork(id, kind); }
        catch {
          entry.provider.close();
          network.delete(id);
        }
      }
    },
    home: (id: string): ResourcePath => id.startsWith("archive:") ? { segments: [] } : (network.get(id) ?? hosts.get(id) ?? sftp.get(id))!.home,
    /** A profile endpoint's connection is gone (its target changed or it was removed): drop its provider. */
    forget(id: string) {
      network.get(id)?.provider.close();
      network.delete(id);
    },
    protectedPathsFor: (id: string) => {
      if (id.startsWith("archive:") || network.has(id) || profiles.has(id)) return [];
      const host = hosts.get(id) ?? sftp.get(id);
      return host ? [host.home] : null;
    },
    provider(id: string): FileProvider {
      if (id.startsWith("archive:")) return archives()?.provider(id.slice("archive:".length)) ?? (() => {
        throw new CommanderError("not_found", "Archive is not open");
      })();
      const kind = id.split(":", 1)[0];
      if (ExtensionProtocol.safeParse(kind).success && profiles.has(id)) return prepareNetwork(id, kind).provider;
      const provider = hosts.get(id)?.provider ?? sftp.get(id)?.provider ?? network.get(id)?.provider;
      if (!provider && offline.has(id)) throw hostOffline();
      // A profile that exists but has no provider yet is unsupported; one that is gone is not found.
      if (!provider && profiles.has(id)) throw new CommanderError("unsupported", "The server cannot do this operation");
      if (!provider) throw new CommanderError("not_found", "Endpoint is unavailable");
      return provider;
    },
    async close() {
      closed = true;
      closing.abort();
      await Promise.allSettled(loadingSftp.values());
      await Promise.allSettled([...sftp.values()].map(({ provider, closing }) => Promise.allSettled([provider.close(), closing])));
      sftp.clear();
      for (const { provider } of network.values()) provider.close();
      network.clear();
      hosts.clear();
    },
  };
}

export type Endpoints = ReturnType<typeof createEndpoints>;
