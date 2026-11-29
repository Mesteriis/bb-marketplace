import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { checkHelperIntegrity } from "../../../src/adapters/bb/archive-helper-integrity.ts";
import { SmbHelperClient, type SmbHelperPort, type SmbRequestOptions } from "../../../src/adapters/bb/smb-helper.ts";
import { createSmbProvider, type SmbProfile, type SmbProvider } from "../../../src/adapters/bb/smb-provider.ts";
import { targetDigest } from "../../../src/core/connection-profile.ts";
import type { Endpoint } from "../../../src/core/model.ts";
import { join, type ResourcePath } from "../../../src/core/path.ts";
import type { SmbStand } from "./stand.ts";

const RELEASE = fileURLToPath(new URL("../../../bin/commander-smb-helper", import.meta.url));
const DEBUG = fileURLToPath(new URL("../../../smb-helper/target/debug/commander-smb-helper", import.meta.url));

/** The helper binary the stand runs: the checked release one, or (COMMANDER_SMB_HELPER=debug) the debug build without the checksum. */
export function helperBinary(): { binPath: string; checked: boolean } {
  if (process.env.COMMANDER_SMB_HELPER === "debug") return { binPath: DEBUG, checked: false };
  if (!existsSync(RELEASE)) throw new Error("bin/commander-smb-helper is missing: run npm run build:smb-helper (or COMMANDER_SMB_HELPER=debug)");
  return { binPath: RELEASE, checked: true };
}

export interface Counting { requests(): number; hold(): () => void }

/** A helper client that counts the requests it is given and can hold the next one in flight. */
export function countingHelper(make: () => SmbHelperPort, counting: { count: number; gates: Promise<void>[] }): SmbHelperPort {
  const inner = make();
  return {
    get alive() { return inner.alive; },
    start: () => inner.start(),
    close: () => inner.close(),
    async request(body, options?: SmbRequestOptions) {
      counting.count++;
      const gate = counting.gates.shift();
      if (gate) await gate;
      return inner.request(body, options);
    },
  };
}

export function realHelper(): SmbHelperPort {
  const { binPath, checked } = helperBinary();
  return new SmbHelperClient({
    binPath, helperVersion: "0.1.0", platform: process.platform, arch: process.arch,
    spawn: (command, args, options) => spawn(command, args, { env: options.env, stdio: ["pipe", "pipe", "pipe"] }),
    integrity: checked ? checkHelperIntegrity : () => ({ ok: true }),
    requestTimeoutMs: 60_000,
  });
}

export async function smbProfile(stand: SmbStand, port: number, over: Partial<SmbProfile> = {}): Promise<SmbProfile> {
  const id = randomUUID();
  const target = await targetDigest({ protocol: "smb", host: "127.0.0.1", port, share: stand.share });
  return {
    id, protocol: "smb", name: "stand", host: "127.0.0.1", port, username: stand.username, domain: null, share: stand.share,
    signing: "required", encryption: "required", encryptionConsent: false, checkWindowConsent: true, secretRef: null, target,
    createdAt: new Date().toISOString(), probe: null, ...over,
  } as SmbProfile;
}

export const endpointFor = (profile: SmbProfile): Endpoint =>
  ({ id: `smb:${profile.id}`, provider: "smb", label: "stand", machine: "127.0.0.1", hostId: null, readOnly: false, caseSensitive: false }) as Endpoint;

export interface StandProvider { provider: SmbProvider; profile: SmbProfile; counting: { count: number; gates: Promise<void>[] }; root: ResourcePath }

/** A provider on its own empty directory of the share, probed by the owner's probe first (so write is declared). */
export async function standProvider(stand: SmbStand, port: number, over: Partial<SmbProfile> = {}, helper: () => SmbHelperPort = realHelper): Promise<StandProvider> {
  const counting = { count: 0, gates: [] as Promise<void>[] };
  const secret = async () => new TextEncoder().encode(stand.password);
  const base = await smbProfile(stand, port, over);
  const unconfirmed = createSmbProvider({ endpoint: endpointFor(base), profile: base, secret, helper: () => countingHelper(helper, counting) });
  const probeKey = `.commander-probe-${randomUUID()}`;
  const outcome = await unconfirmed.probeWrite({ probeKey }, new AbortController().signal);
  await unconfirmed.close();
  const profile: SmbProfile = { ...base, probe: { at: new Date().toISOString(), target: base.target, server: null, etag: null, atomicCreate: outcome.atomicCreate, atomicReplace: outcome.atomicReplace, keepsTime: outcome.keepsTime, versioning: null } };
  const provider = createSmbProvider({ endpoint: endpointFor(profile), profile, secret, helper: () => countingHelper(helper, counting) });
  const root = join({ segments: [] }, { t: `case-${randomUUID().slice(0, 8)}` });
  await provider.mkdir(root, new AbortController().signal);
  return { provider, profile, counting, root };
}
