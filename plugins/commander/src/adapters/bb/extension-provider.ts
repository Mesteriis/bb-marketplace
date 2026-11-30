import { randomUUID } from "node:crypto";
import { CAPABILITY_NAMES, CommanderError, type ErrorReason } from "../../core/errors.ts";
import { probeFresh, profileMachine, type ConnectionProfile, type SecretInput, type TlsPin } from "../../core/connection-profile.ts";
import type { ProviderContribution } from "../../core/extension/manifest.ts";
import { hasSecretFields, profileFields } from "../../core/extension/profile-schema.ts";
import type { Capability } from "../../core/model.ts";
import { samePath } from "../../core/path.ts";
import { ExtMethods, type ExtMethod } from "../../core/wire/extension-protocol.ts";
import { FRAME_LIMITS } from "../../core/wire/frames.ts";
import type { InstalledExtension } from "../../core/wire/rpc.ts";
import type { ExtensionHost, CallOptions } from "./extension-host.ts";
import { extensionFailed } from "./extension-process.ts";
import type { ProtocolEntry } from "./protocol-registry.ts";

type Transport = { tls: "required" | "none"; tlsPin: TlsPin | null; plaintextConsent: boolean };
type TlsEvidence = { tlsLeafSha256?: string | undefined; tlsAuthorized?: boolean | undefined };
type ReadCapability = "list" | "stat" | "read" | "seek";
const readable = new Set<string>(["list", "stat", "read", "seek"]);
const unsupported = (capability: Capability) => new CommanderError(
  "unsupported", "The server cannot do this operation", false, `capability_${capability}` as ErrorReason,
);

export function checkExtensionSecretTransport(profile: Transport, evidence: TlsEvidence): void {
  const accepted = profile.tls === "none" ? profile.plaintextConsent
    : evidence.tlsLeafSha256 !== undefined
      && (profile.tlsPin ? evidence.tlsLeafSha256 === profile.tlsPin.sha256 : evidence.tlsAuthorized === true);
  if (!accepted) throw new CommanderError("connection_failed", "The extension did not confirm the profile's TLS requirements", false, "tls_rejected");
}

interface ProviderLease {
  call(method: string, params: unknown, signal: AbortSignal, options?: CallOptions): Promise<unknown>;
  release(): Promise<void>;
}

export function extensionProtocolEntry(
  ext: InstalledExtension & { providerRevision?: string },
  contribution: ProviderContribution,
  host: Pick<ExtensionHost, "call"> & { acquire?(lifetime: "call" | "job"): ProviderLease },
): ProtocolEntry {
  const { kind, address } = contribution;
  // Offset reads are tied to the package that actually proved them.
  const revision = ext.providerRevision ?? `${ext.id}:${ext.version}:${ext.sha256Manifest}`;
  const configSchema = profileFields(contribution.profileSchema, false);
  const secretSchema = profileFields(contribution.profileSchema, true);

  async function call<M extends Extract<ExtMethod, `provider.${string}`>>(
    method: M, profile: ConnectionProfile, params: Record<string, unknown>, signal: AbortSignal,
    getSecret?: (signal: AbortSignal) => Promise<SecretInput>, onData?: (bytes: Uint8Array) => void, lease?: ProviderLease,
  ) {
    if (ext.state !== "enabled") throw extensionFailed(ext.state);
    if (!("config" in profile) || profile.protocol !== kind || profile.extensionId !== ext.id) throw extensionFailed("disabled");
    if ((profile.address ?? "network") !== address) throw extensionFailed("incompatible");
    const config = configSchema.safeParse(profile.config);
    if (!config.success) throw new CommanderError("invalid_name", "Invalid extension profile settings");

    const profileHandle = randomUUID();
    const transport: Transport | null = profile.address === "none" ? null : profile;
    const provider = { kind, profileHandle, ...(transport ? {} : { address: "none" }), config: transport && "host" in profile
      ? { ...config.data, host: profile.host, port: profile.port, username: profile.username,
        tls: transport.tls, tlsPin: transport.tlsPin, plaintextConsent: transport.plaintextConsent }
      : config.data };
    let refusal: CommanderError | undefined;
    let attested = !transport || transport.tls === "none";
    if (transport && attested) checkExtensionSecretTransport(transport, {});
    function confirm(request: TlsEvidence & { profileHandle: string }, channel: "tls" | "secret") {
      if (refusal) throw refusal;
      if (request.profileHandle !== profileHandle) throw extensionFailed("protocol_error");
      try {
        if (!transport && channel === "tls") throw extensionFailed("protocol_error");
        if (transport) checkExtensionSecretTransport(transport, request);
        attested = true;
      } catch (error) {
        if (error instanceof CommanderError) refusal = error;
        throw error;
      }
    }
    const transient = lease ? undefined : host.acquire?.("call");
    try {
      const invoke = (lease ?? transient)?.call ?? ((method: string, params: unknown, signal: AbortSignal, options?: CallOptions) =>
        host.call({ ...ext, providerRevision: revision }, method, params, signal, options));
      const result = await invoke(method, { ...params, provider }, signal, {
        onData,
        serve: {
          providerRevision: revision,
          tls: (request) => confirm(request, "tls"),
          ...(getSecret && hasSecretFields(contribution.profileSchema) ? { async secret(request, callbackSignal) {
            confirm(request, "secret");
            try {
              const secret = await getSecret(callbackSignal);
              callbackSignal.throwIfAborted();
              if (!("fields" in secret) || !secretSchema.safeParse(secret.fields).success) {
                throw new CommanderError("auth_failed", "Invalid extension profile credential");
              }
              return new TextEncoder().encode(JSON.stringify(secret.fields));
            } catch (error) {
              if (error instanceof CommanderError) refusal = error;
              throw error;
            }
          } } : {}),
        },
      });
      if (refusal) throw refusal;
      if (transport && !attested) checkExtensionSecretTransport(transport, {});
      return ExtMethods[method].result.parse(result) as ReturnType<typeof ExtMethods[M]["result"]["parse"]>;
    } catch (error) {
      throw refusal ?? error;
    } finally {
      await transient?.release();
    }
  }

  function state(capability: Capability, observed: Partial<Record<ReadCapability, string>> | undefined) {
    if (!readable.has(capability)) return "no";
    const name = capability as ReadCapability;
    const declared = contribution.capabilities[name];
    if (declared === "no") return "no";
    if (observed) return observed[name] === "yes" ? "yes" : "no";
    if (name !== "seek" && declared === "yes") return "yes";
    return "conditional";
  }

  return {
    kind,
    extension: { id: ext.id, version: revision, kind, address, title: contribution.title, profileSchema: contribution.profileSchema, state: ext.state },
    writesTrial: false,
    checker: {
      async probe({ profile, signal, getSecret }) {
        if (contribution.capabilities.probe === "no") throw new CommanderError("unsupported", "The extension does not support a profile check");
        const result = await call("provider.probe", profile, {}, signal, getSecret);
        return {
          tls: null, cleanup: "none", steps: [{ id: "connect", ok: true }],
          observed: { server: null, etag: null, atomicCreate: false, atomicReplace: false, versioning: null,
            extensionCapabilities: result.capabilities, extensionVersion: revision },
        };
      },
    },
    capabilities: ({ probe }) => ({
      rows: CAPABILITY_NAMES.map((capability) => ({
        capability,
        cell: { state: state(capability, probe?.fresh && probe.extensionVersion === revision ? probe.extensionCapabilities : undefined), note: null },
      })),
      time: [],
    }),
    createProvider({ id, uuid, profile, profiles, lease: lifetime }) {
      const closed = new AbortController();
      const lease = lifetime === "job" ? host.acquire?.("job") : undefined;
      const getSecret = profile.secretRef ? (signal: AbortSignal) => profiles.secret(uuid, signal, profile.target) : undefined;
      let active = 0;
      let retired = false;
      function close() {
        if (closed.signal.aborted) return;
        closed.abort();
        void lease?.release();
      }
      async function run<T>(signal: AbortSignal, action: (combined: AbortSignal) => Promise<T>): Promise<T> {
        if (retired || closed.signal.aborted) throw extensionFailed("disabled");
        active++;
        try { return await action(AbortSignal.any([signal, closed.signal])); }
        finally {
          active--;
          if (retired && !active) close();
        }
      }
      function observed() {
        const current = profiles.profile(uuid);
        if (current?.target !== profile.target) return undefined;
        const evidence = current.probe?.extensionVersion === revision ? current : profile;
        if (evidence.probe?.extensionVersion === revision && probeFresh(evidence)) return evidence.probe.extensionCapabilities;
      }
      function requireCapability(capability: ReadCapability) {
        const status = state(capability, observed());
        if (status === "no" || (capability === "seek" && status !== "yes")) throw unsupported(capability);
      }
      return {
        endpoint: { id, provider: kind, label: profile.name, machine: profileMachine(profile), hostId: null, readOnly: true, caseSensitive: true },
        get capabilities() {
          const latest = observed();
          return new Set(CAPABILITY_NAMES.filter((cap) => state(cap, latest) === "yes"));
        },
        get capabilitiesPending() {
          const latest = observed();
          return new Set(CAPABILITY_NAMES.filter((cap) => cap !== "seek" && state(cap, latest) === "conditional"));
        },
        async list(path, params, signal) {
          requireCapability("list");
          const page = await run(signal, (combined) => call("provider.list", profile, { path, ...params }, combined, getSecret, undefined, lease));
          if (page.entries.length > params.limit) throw extensionFailed("protocol_error");
          return page;
        },
        async stat(path, signal) {
          requireCapability("stat");
          const { entry } = await run(signal, (combined) => call("provider.stat", profile, { path }, combined, getSecret, undefined, lease));
          const requested = path.segments.at(-1);
          if (entry && requested && !samePath({ segments: [entry.name] }, { segments: [requested] }, true)) throw extensionFailed("protocol_error");
          return entry;
        },
        async read(path, offset, length, expect, signal) {
          requireCapability("read");
          if (offset > 0n) requireCapability("seek");
          const bytes = new Uint8Array(Math.min(length, FRAME_LIMITS.dataMax));
          let received = 0;
          await run(signal, (combined) => call("provider.read", profile, { path, offset: offset.toString(), length: bytes.length, expect }, combined, getSecret, (chunk) => {
            bytes.set(chunk, received);
            received += chunk.length;
          }, lease));
          return bytes.subarray(0, received);
        },
        async openWrite() { throw unsupported("write"); },
        async mkdir() { throw unsupported("mkdir"); },
        async rename() { throw unsupported("rename"); },
        async remove() { throw unsupported("remove"); },
        close,
        retire() {
          retired = true;
          if (!active) close();
        },
      };
    },
  };
}
