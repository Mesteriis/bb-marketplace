import { X509Certificate } from "node:crypto";
import { experimental_PluginRpcRefusal } from "@get-bb/plugin-sdk";
import {
  ConnectionProfile, NetworkProtocol, ProbeKey, ProfileDraft, SecretInput, probeFresh, profileAddress, profileMachine, secretMatches, secretRefFor, targetDigest, toProfileView,
  writeAccess, type SecretEnvelope, type ProbeResult,
} from "../../core/connection-profile.ts";
import { NETWORK_KIND_PATTERN, ExtensionProtocol } from "../../core/protocol-kind.ts";
import { hasSecretFields, profileFields } from "../../core/extension/profile-schema.ts";
import { FRAME_LIMITS } from "../../core/wire/frames.ts";
import { extensionFailed } from "./extension-process.ts";
import type { ProtocolRegistry } from "./protocol-registry.ts";
import type { MatrixBuilder } from "../../core/capability-matrix.ts";
import { CommanderError } from "../../core/errors.ts";
import type { Initiator } from "../../core/model.ts";
import type { TlsCandidate } from "../../core/wire/rpc.ts";
import type { createAgentGrants } from "./agent-grants.ts";
import { MAX_PROBE_MARKS, type ProfileStore } from "./profile-store-sqlite.ts";
import { VaultError, type VaultClient } from "./vault-client.ts";

/**
 * What a probe found. `observed` is null when nothing about the server could be established (the probe did not run
 * or failed before it learned anything): then no result is stored. `cleanup` says whether the probe object is gone;
 * "left" means Commander could not prove the object was its own, so it stays and the owner is told its path.
 */
export interface ProbeOutcome {
  tls: TlsCandidate | null;
  steps: { id: string; ok: boolean }[];
  cleanup: "removed" | "left" | "none";
  /**
   * The exact names (the main `probeKey` and the extra ones `probeNames` gave) the cleanup could NOT confirm removed. When given, every
   * other mark is dropped and each listed one stays; when absent, `cleanup: "left"` keeps the main mark and nothing else is left.
   */
  left?: string[];
  observed: Pick<ProbeResult, "server" | "etag" | "atomicCreate" | "atomicReplace" | "versioning" | "atomicDelete" | "keepsTime" | "extensionCapabilities" | "extensionVersion"> | null;
}

/** The port the protocol providers implement (tasks 9–12); the core never writes a probe on its own. */
export interface ProfileChecker {
  /** Is there a provider for this protocol? Without one no probe is started and no mark is made. */
  supports(protocol: NetworkProtocol): boolean;
  /**
   * Does the check write a trial object? Default yes. A check that writes none (FTP: connect, pin, sign in, list the root)
   * has no path to confirm and leaves no mark in the database, so a run of failed sign-ins cannot block later checks.
   */
  writesTrial?(protocol: NetworkProtocol): boolean;
  /**
   * The other names the trial writes, derived from `probeKey` (SMB: the temp `<probeKey>.part`). They are marked before the first
   * request exactly like the main name, and each mark is dropped only when the probe's cleanup confirmed that object removed.
   */
  probeNames?(protocol: NetworkProtocol, probeKey: string): string[];
  /** `probeKey` is null exactly when the check writes no trial object. */
  probe(input: { profile: ConnectionProfile; secret: SecretEnvelope["secret"] | null; getSecret?: (signal: AbortSignal) => Promise<SecretInput>; probeKey: string | null; signal: AbortSignal }): Promise<ProbeOutcome>;
}

/** Until a protocol has a provider, a probe is an honest `unsupported`. */
export const unsupportedChecker: ProfileChecker = {
  supports: () => false,
  async probe() {
    throw new CommanderError("unsupported", "The server cannot do this operation");
  },
};

const ENDPOINT_PATTERN = new RegExp(`^(${NETWORK_KIND_PATTERN}):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$`);
export const profileEndpointId = (profile: { protocol: NetworkProtocol; id: string }) => `${profile.protocol}:${profile.id}`;
export function parseProfileEndpoint(id: string): { protocol: NetworkProtocol; profileId: string } | null {
  const match = ENDPOINT_PATTERN.exec(id);
  return match && !["host", "local", "archive", "sftp"].includes(match[1]) ? { protocol: match[1] as NetworkProtocol, profileId: match[2] } : null;
}

const MAX_PROFILES = 256;
const refuse = (code: experimental_PluginRpcRefusal["code"], message: string) => new experimental_PluginRpcRefusal({ code, message });

type PlanRefs = {
  id: string; sourceEndpoint: string | null; targetEndpoint: string | null;
  items: readonly { source: { endpoint: string } | null; target: { endpoint: string } | null; requireAbsent?: { endpoint: string } }[];
};

function endpointsOf(plan: PlanRefs): Set<string> {
  const ids = new Set<string>();
  for (const id of [plan.sourceEndpoint, plan.targetEndpoint]) if (id) ids.add(id);
  for (const item of plan.items) for (const ref of [item.source, item.target, item.requireAbsent]) if (ref) ids.add(ref.endpoint);
  return ids;
}

export interface ProfileEndpoint {
  id: string; provider: NetworkProtocol; hostId: null; label: string; machine: string; readOnly: boolean; caseSensitive: boolean;
}

export function createProfileOperations(deps: {
  store: ProfileStore;
  vault: VaultClient;
  grants: Pick<ReturnType<typeof createAgentGrants>, "revokeEndpoint" | "forgetEndpoint">;
  checker: ProfileChecker;
  now(): Date;
  uuid(): string;
  /** The matrix builder of a protocol, from its registry entry; none for a protocol that is not registered. */
  protocols?: ProtocolRegistry;
  matrixFor?(protocol: NetworkProtocol): MatrixBuilder | undefined;
  /** A fresh random generation for a secret reference: 32 lowercase hex characters. */
  generation(): string;
  /** The endpoint's target or existence changed: stop the jobs that use it. */
  onInvalidate(endpointId: string): Promise<void>;
  /** The secret of an endpoint was replaced: a connection opened with the old one must not be used again. */
  onSecretChanged?(endpointId: string): void | Promise<void>;
  /** The set of endpoints changed. */
  onChange(): void;
  /** Fixed text only: nothing from a secret, an address or an error cause. */
  log(message: string): void;
}) {
  const { store, vault, grants, checker } = deps;
  // Every change runs one at a time, so a Vault write and the row that points at it cannot interleave with another change.
  let tail: Promise<unknown> = Promise.resolve();
  function serial<T>(action: () => Promise<T>): Promise<T> {
    const result = tail.then(action);
    tail = result.catch(() => {});
    return result;
  }
  function owner(initiator: Initiator) {
    if (initiator.kind !== "owner") throw refuse("forbidden", "Connection profiles belong to the owner");
  }
  function extensionFor(profile: Pick<ConnectionProfile, "protocol" | "extensionId">) {
    const extension = deps.protocols?.get(profile.protocol)?.extension;
    return extension && (!profile.extensionId || profile.extensionId === extension.id) ? extension : undefined;
  }
  function requireExtension(profile: Pick<ConnectionProfile, "protocol" | "extensionId">, address?: "network" | "none") {
    const extension = extensionFor(profile);
    if (!extension) throw extensionFailed("disabled");
    if (extension.state !== "enabled") throw extensionFailed(extension.state);
    if (address !== undefined && address !== (extension.address ?? "network")) throw extensionFailed("incompatible");
    return extension;
  }
  function draftOf(input: unknown, old?: ConnectionProfile) {
    const parsed = ProfileDraft.safeParse(input);
    if (!parsed.success) throw refuse("invalid", "Invalid connection profile");
    const draft = parsed.data;
    if (!("config" in draft)) return draft;
    const extension = requireExtension({ protocol: draft.protocol, extensionId: old?.extensionId }, profileAddress(draft));
    if (!profileFields(extension.profileSchema, false).safeParse(draft.config).success) {
      throw refuse("invalid", "Invalid extension profile settings");
    }
    return { ...draft, extensionId: extension.id };
  }
  function pinnable(draft: ProfileDraft) {
    if (!("tlsPin" in draft) || !draft.tlsPin) return;
    try {
      const certificate = new X509Certificate(draft.tlsPin.certPem);
      const own = certificate.fingerprint256.replaceAll(":", "").toLowerCase();
      const selfSigned = certificate.subject === certificate.issuer && certificate.verify(certificate.publicKey);
      if (own === draft.tlsPin.sha256 && selfSigned) return;
    } catch {
      // Falls through to the refusal below.
    }
    throw refuse("invalid", "Only a self-signed certificate can be pinned, with its own SHA-256 fingerprint");
  }
  const view = (profile: ConnectionProfile) => {
    const meta = store.meta(profile.id);
    const extension = "config" in profile ? extensionFor(profile) : undefined;
    const addressMismatch = extension?.state === "enabled" && profileAddress(profile) !== (extension.address ?? "network");
    const extensionState = addressMismatch ? "incompatible" : "config" in profile ? extension?.state ?? "disabled" : undefined;
    const build = !extensionState || extensionState === "enabled" ? deps.matrixFor?.(profile.protocol) : undefined;
    const matrix = build ? build({
      write: writeAccess(profile),
      probe: profile.probe ? { at: profile.probe.at, fresh: probeFresh(profile), keepsTime: profile.probe.keepsTime ?? null, extensionCapabilities: profile.probe.extensionCapabilities, extensionVersion: profile.probe.extensionVersion } : null,
    }) : null;
    return toProfileView(profile, { matrix, addressMismatch, secretSupported: extension ? hasSecretFields(extension.profileSchema) : undefined, probeStale: "config" in profile && !!profile.probe && profile.probe.extensionVersion !== extension?.version, extensionState: extensionState === "enabled" ? null : extensionState, probePath: store.probeMarks(profile.id).at(-1)?.key ?? null, probeMarks: store.probeMarks(profile.id).map((mark) => mark.key), targetGeneration: meta?.generation ?? 0, revision: meta?.revision ?? 0, secretAt: meta?.secretAt ?? null });
  };
  // One-time confirmations of a probe: bound to the profile, its target generation and the exact path, short-lived.
  const confirmations = new Map<string, { profileId: string; generation: number; probePath: string; expires: number }>();
  const probing = new Map<string, string>();
  const CONFIRMATION_MS = 5 * 60_000;
  function generationOf(id: string): number {
    const meta = store.meta(id);
    if (!meta) throw refuse("not_found", "Connection profile not found");
    return meta.generation;
  }
  function existing(id: string): ConnectionProfile {
    const profile = store.get(id);
    if (!profile) throw refuse("not_found", "Connection profile not found");
    return profile;
  }

  /** The secret of the current target, or `credential_missing`: a record bound to another target is not used. */
  async function secretOf(profile: ConnectionProfile, signal: AbortSignal): Promise<SecretEnvelope["secret"]> {
    if (profile.secretRef === null) throw new VaultError("credential_missing");
    const envelope = await vault.get(profile.secretRef, signal);
    if (envelope.target !== profile.target) throw new VaultError("credential_missing");
    return envelope.secret;
  }

  /** A profile-scoped Vault read, guarded against other concurrent profile edits. */
  async function secretFor(id: string, signal: AbortSignal, expectedTarget?: string) {
    const profile = existing(id);
    if (expectedTarget !== undefined && profile.target !== expectedTarget) throw new VaultError("credential_missing");
    const secret = await secretOf(profile, signal);
    if (expectedTarget !== undefined && existing(id).secretRef !== profile.secretRef) throw new VaultError("credential_missing");
    return secret;
  }

  return {
    async list(initiator: Initiator) {
      owner(initiator);
      const extensionProtocols = (deps.protocols?.kinds ?? []).flatMap((kind) => {
        if (!ExtensionProtocol.safeParse(kind).success) return [];
        const extension = deps.protocols?.get(kind)?.extension;
        return extension?.state === "enabled" ? [{ kind, title: extension.title, address: extension.address ?? "network", profileSchema: extension.profileSchema }] : [];
      });
      return { profiles: store.list().map(view), ...(extensionProtocols.length ? { extensionProtocols } : {}) };
    },

    create(initiator: Initiator, input: unknown) {
      return serial(async () => {
        owner(initiator);
        const draft = draftOf(input);
        pinnable(draft);
        if (store.list().length >= MAX_PROFILES) throw refuse("conflict", "Too many connection profiles");
        const profile = ConnectionProfile.parse({
          ...draft, id: deps.uuid(), secretRef: null, target: await targetDigest(draft), createdAt: deps.now().toISOString(), probe: null,
        });
        store.insert(profile);
        deps.onChange();
        return view(profile);
      });
    },

    update(initiator: Initiator, id: string, input: unknown, revision: number) {
      return serial(async () => {
        owner(initiator);
        const old = existing(id);
        const draft = draftOf(input, old);
        // A stale form (another tab changed the profile) changes nothing, and revokes nothing.
        if (store.meta(id)?.revision !== revision) throw new CommanderError("changed_since_plan", "The profile changed since this form was opened");
        if (draft.protocol !== old.protocol) throw refuse("invalid", "The protocol of a profile cannot change");
        pinnable(draft);
        const target = await targetDigest(draft);
        const retargeted = target !== old.target;
        const next = ConnectionProfile.parse({
          ...draft, id, createdAt: old.createdAt, secretRef: retargeted ? null : old.secretRef, target,
          probe: retargeted ? null : old.probe,
        });
        const endpoint = profileEndpointId(next);
        const at = deps.now().toISOString();
        // Grants go first: if anything below fails, the old grants are gone, never the other way round.
        if (retargeted) await grants.revokeEndpoint(endpoint);
        store.save(next, { ...(retargeted ? { bumpGeneration: true, secretAt: null } : {}), deleteRefs: retargeted && old.secretRef ? [old.secretRef] : [], at });
        if (retargeted) await deps.onInvalidate(endpoint);
        deps.onChange();
        return { profile: view(next), retargeted };
      });
    },

    remove(initiator: Initiator, id: string) {
      return serial(async () => {
        owner(initiator);
        const profile = existing(id);
        const endpoint = profileEndpointId(profile);
        await grants.revokeEndpoint(endpoint);
        store.remove(id, profile.secretRef ? [profile.secretRef] : [], deps.now().toISOString());
        await grants.forgetEndpoint(endpoint);
        await deps.onInvalidate(endpoint);
        deps.onChange();
        return {};
      });
    },

    /**
     * The secret enters here and only here. The new Vault record is written under a new generation, and the intent to
     * remove it exists before the write, so a crash cannot leave a record nobody will remove; the old record's removal
     * is queued in the same transaction that points the profile at the new one.
     */
    setSecret(initiator: Initiator, id: string, input: unknown, generation: number, signal: AbortSignal) {
      return serial(async () => {
        owner(initiator);
        const profile = existing(id);
        // The dialog was opened for one target; if another tab changed it, the secret is not written for the new one.
        if (generationOf(id) !== generation) throw new CommanderError("changed_since_plan", "The connection target changed since this dialog was opened");
        const secret = SecretInput.safeParse(input);
        if (!secret.success || !secretMatches(profile.protocol, secret.data)) throw refuse("invalid", "Invalid secret");
        if ("config" in profile) {
          const extension = requireExtension(profile, profileAddress(profile));
          if (!hasSecretFields(extension.profileSchema) || !("fields" in secret.data) || !profileFields(extension.profileSchema, true).safeParse(secret.data.fields).success
            || new TextEncoder().encode(JSON.stringify(secret.data.fields)).length > FRAME_LIMITS.secretMax) {
            throw refuse("invalid", "Invalid extension profile credential");
          }
        }
        const ref = secretRefFor(profile.protocol, profile.id, deps.generation(), "config" in profile ? deps.protocols : undefined);
        const at = deps.now().toISOString();
        store.addIntent(ref, at);
        await vault.put(ref, { v: 1, target: profile.target, secret: secret.data }, signal);
        store.save({ ...profile, secretRef: ref }, { secretAt: at, deleteRefs: profile.secretRef ? [profile.secretRef] : [], dropIntents: [ref], at });
        await deps.onSecretChanged?.(profileEndpointId(profile));
        deps.onChange();
        return {};
      });
    },

    /**
     * The only path of a probe write, and only the owner's. Without `confirm` nothing is sent: the answer names the
     * object the probe will write. With it, the key and owner are recorded before the first request.
     */
    async test(initiator: Initiator, id: string, generation: number, confirm: { probePath: string; token: string } | undefined, signal: AbortSignal) {
      owner(initiator);
      const known = existing(id);
      if ("config" in known) requireExtension(known, profileAddress(known));
      if (!checker.supports(known.protocol)) throw new CommanderError("unsupported", "The server cannot do this operation");
      if (checker.writesTrial?.(known.protocol) === false) {
        // A check with no trial object: nothing to confirm, no path, no mark. It runs at once, for the target the dialog was opened for.
        if (generationOf(id) !== generation) throw new CommanderError("changed_since_plan", "The connection target changed since this dialog was opened");
        if (probing.has(id)) throw refuse("conflict", "Another check of this profile is running");
        probing.set(id, "");
        try {
          const started = await serial(async () => {
            const profile = existing(id);
            if (generationOf(id) !== generation) throw new CommanderError("changed_since_plan", "The connection target changed since the check was started");
            return { profile, secret: profile.secretRef === null || "config" in profile ? null : await secretOf(profile, signal) };
          });
          const outcome = await checker.probe({
            profile: started.profile, secret: started.secret, probeKey: null, signal,
            ...("config" in started.profile && started.profile.secretRef !== null
              ? { getSecret: (callbackSignal: AbortSignal) => secretFor(started.profile.id, callbackSignal, started.profile.target) } : {}),
          });
          return await serial(async () => {
            let profile = existing(id);
            if (profile.target !== started.profile.target || generationOf(id) !== generation) throw refuse("conflict", "The profile changed during the check");
            let probe: ProbeResult | null = null;
            if (outcome.observed) {
              probe = { at: deps.now().toISOString(), target: profile.target, ...outcome.observed };
              profile = ConnectionProfile.parse({ ...profile, probe });
              store.save(profile, {});
            }
            deps.onChange();
            return { kind: "result" as const, profile: view(profile), tls: outcome.tls, steps: outcome.steps, cleanup: "none" as const, probe };
          });
        } finally {
          probing.delete(id);
        }
      }
      if (!confirm) {
        // The dialog shows the profile it was opened for; a token is issued only for that target.
        if (generationOf(id) !== generation) throw new CommanderError("changed_since_plan", "The connection target changed since this dialog was opened");
        const token = deps.uuid();
        const probePath = `.commander-probe-${deps.uuid()}`;
        for (const [key, value] of confirmations) if (value.expires <= deps.now().getTime()) confirmations.delete(key);
        confirmations.set(token, { profileId: id, generation, probePath, expires: deps.now().getTime() + CONFIRMATION_MS });
        return { kind: "confirm" as const, probePath, token };
      }
      const key = ProbeKey.safeParse(confirm.probePath);
      if (!key.success) throw refuse("invalid", "Invalid probe path");
      // The confirmation is used once, and only for the profile, target generation and path it was shown for.
      const shown = confirmations.get(confirm.token);
      confirmations.delete(confirm.token);
      if (!shown || shown.expires <= deps.now().getTime() || shown.profileId !== id || shown.probePath !== key.data) {
        throw refuse("conflict", "The probe confirmation is not valid; start the check again");
      }
      if (probing.has(id)) throw refuse("conflict", "Another check of this profile is running");
      probing.set(id, key.data);
      try {
        const started = await serial(async () => {
          const profile = existing(id);
          if (generationOf(id) !== shown.generation) throw new CommanderError("changed_since_plan", "The connection target changed since the check was confirmed");
          const secret = profile.secretRef === null ? null : await secretOf(profile, signal);
          const names = [key.data, ...(checker.probeNames?.(profile.protocol, key.data) ?? []).filter((name) => ProbeKey.safeParse(name).success)];
          // Every name the trial will write is reserved first; if they do not all fit, the probe does not start.
          if (store.probeMarks(id).length + names.length > MAX_PROBE_MARKS) throw refuse("conflict", "Too many unresolved probe objects; remove them and clear the marks first");
          for (const name of names) store.addProbeMark(id, { key: name, owner: "owner", profileId: id, at: deps.now().toISOString() });
          return { profile, secret, extras: names.slice(1) };
        });
        const outcome = await checker.probe({ profile: started.profile, secret: started.secret, probeKey: key.data, signal });
        return await serial(async () => {
          let profile = existing(id);
          if (profile.target !== started.profile.target || generationOf(id) !== shown.generation) throw refuse("conflict", "The profile changed during the check");
          let probe: ProbeResult | null = null;
          if (outcome.observed) {
            probe = { at: deps.now().toISOString(), target: profile.target, ...outcome.observed };
            profile = ConnectionProfile.parse({ ...profile, probe });
            store.save(profile, {});
          }
          // Only this probe's own mark is cleared; an older unresolved probe keeps its mark.
          const stays = outcome.left ?? (outcome.cleanup === "left" ? [key.data] : []);
          for (const name of [key.data, ...started.extras]) if (!stays.includes(name)) store.removeProbeMark(id, name);
          deps.onChange();
          return { kind: "result" as const, profile: view(profile), tls: outcome.tls, steps: outcome.steps, cleanup: outcome.cleanup, probe };
        });
      } finally {
        probing.delete(id);
      }
    },

    /** The stored profile (internal: it carries the secret reference and the target digest, so it never reaches an RPC reply). */
    profile(id: string): ConnectionProfile | null {
      return store.get(id);
    },

    secretFor,

    /** The target generation of each profile endpoint, read before planning starts. */
    snapshot(plan: Pick<PlanRefs, "sourceEndpoint" | "targetEndpoint" | "items"> | { ids: readonly string[] }): Map<string, number> {
      const ids = "ids" in plan ? new Set(plan.ids) : endpointsOf({ id: "", ...plan });
      const result = new Map<string, number>();
      for (const id of ids) {
        const parsed = parseProfileEndpoint(id);
        const meta = parsed && store.meta(parsed.profileId);
        if (parsed && meta) result.set(id, meta.generation);
      }
      return result;
    },

    /** The target of a profile changed while a plan was being built: that plan is not kept. */
    verify(snapshot: Map<string, number>) {
      for (const [id, generation] of snapshot) {
        const parsed = parseProfileEndpoint(id);
        if (!parsed || store.meta(parsed.profileId)?.generation !== generation) {
          throw new CommanderError("changed_since_plan", "The connection target changed while the plan was being made");
        }
      }
    },

    /** The owner says a leftover probe object was removed by hand; only then its mark is closed. */
    resolveProbe(initiator: Initiator, id: string, probePath: string) {
      return serial(async () => {
        owner(initiator);
        existing(id);
        const key = ProbeKey.safeParse(probePath);
        if (!key.success || !store.probeMarks(id).some((mark) => mark.key === key.data)) throw refuse("not_found", "No such unresolved probe object");
        // A probe that is still running owns its mark: it may yet report that the object was left.
        if (probing.get(id) === key.data) throw refuse("conflict", "This probe is still running");
        store.removeProbeMark(id, key.data);
        deps.onChange();
        return {};
      });
    },

    /** Drops the stamps of plans nobody can run any more. */
    sweepStamps(live: readonly string[]) {
      store.sweepStamps(live);
    },

    /** Records, per profile endpoint of a new plan, the target generation the plan is made against. */
    stamp(plan: PlanRefs) {
      for (const id of endpointsOf(plan)) {
        const parsed = parseProfileEndpoint(id);
        const meta = parsed && store.meta(parsed.profileId);
        if (parsed && meta) store.stamp(plan.id, id, meta.generation);
      }
    },

    /**
     * A plan on a profile endpoint may run only if the profile exists and its target generation is the one the plan was
     * stamped with (a counter, not a clock). A plan with no stamp is refused. The runner calls this before it revalidates.
     */
    gate(plan: PlanRefs, stamps?: ReadonlyMap<string, number>) {
      for (const id of endpointsOf(plan)) {
        const parsed = parseProfileEndpoint(id);
        if (!parsed) continue;
        const meta = store.meta(parsed.profileId);
        if (!meta) throw new CommanderError("not_found", "Endpoint is unavailable");
        const stamped = store.stampOf(plan.id, id) ?? stamps?.get(id) ?? null;
        if (stamped !== meta.generation) {
          throw new CommanderError("changed_since_plan", "The connection target changed since the plan was made");
        }
      }
    },

    has: (endpointId: string) => {
      const parsed = parseProfileEndpoint(endpointId);
      return parsed !== null && store.get(parsed.profileId)?.protocol === parsed.protocol;
    },

    /** The profiles as endpoints for the owner's list. Host and port are the owner's to see. */
    endpointViews(): ProfileEndpoint[] {
      return store.list().map((profile) => ({
        id: profileEndpointId(profile), provider: profile.protocol, hostId: null, label: profile.name,
        machine: profileMachine(profile), readOnly: !writeAccess(profile).write,
        caseSensitive: profile.protocol !== "smb",
      }));
    },

    /**
     * Repeats the Vault removals that were queued (they survive a restart). A removal that fails stays queued and stops
     * the pass: Vault is probably down. Called at start and after profile calls; removing an absent ref succeeds.
     */
    drain(signal: AbortSignal): Promise<void> {
      return serial(async () => {
        for (const { ref } of store.intents()) {
          try {
            await vault.remove(ref, signal);
          } catch {
            deps.log("Commander credential cleanup is pending");
            return;
          }
          store.completeIntent(ref);
        }
      });
    },
  };
}

export type ProfileOperations = ReturnType<typeof createProfileOperations>;
