import { ConnectionProfile, targetDigest, type ProbeResult, type WriteAccess } from "../../../core/connection-profile.ts";
import type { Endpoint } from "../../../core/model.ts";
import type { DavHooks } from "../webdav-client.ts";
import { createWebdavProvider, type WebdavProvider } from "../webdav-provider.ts";
import type { FakeDav } from "./fake-webdav-server.ts";

/** Shared pieces of the WebDAV tests: an endpoint, write-access presets and a provider on a fake or a real server. */
export const DAV_ENDPOINT: Endpoint = {
  id: "webdav:5b568675-f842-4a96-83e0-78ae53d96024", provider: "webdav", label: "dav", machine: "127.0.0.1:0", hostId: null, readOnly: false, caseSensitive: true,
};

/** A fresh probe proved every condition: atomic create (MOVE, PUT If-None-Match, conditional PUT and MOVE), replace and DELETE. */
export const ATOMIC: WriteAccess = { state: "atomic", write: true, window: false, atomicReplace: true, conditionalDelete: true };
/** No probe proved the guarantees (Go, rclone): a write needs the owner's check-window consent and sends no condition. */
export const WINDOW: WriteAccess = { state: "window", write: true, window: true, atomicReplace: false };
export const READ_ONLY: WriteAccess = { state: "unverified", write: false, window: false, atomicReplace: false };

export interface MakeDavOptions {
  access?: WriteAccess | ((observed: { server?: string | null }) => WriteAccess);
  pin?: string | null;
  hooks?: DavHooks;
  secret?: () => Promise<{ password: string }>;
  root?: string;
  host?: string;
  port?: number;
  username?: string;
}

export function makeDavProvider(fake: Pick<FakeDav, "port" | "certPem" | "pin" | "user" | "password">, options: MakeDavOptions = {}): WebdavProvider {
  const access = options.access ?? ATOMIC;
  const pin = options.pin === undefined ? fake.pin : options.pin;
  return createWebdavProvider({
    endpoint: DAV_ENDPOINT,
    config: {
      host: options.host ?? "127.0.0.1", port: options.port ?? fake.port, root: options.root ?? "/", username: options.username ?? fake.user,
      tlsPin: pin === null ? null : { sha256: pin, certPem: fake.certPem },
    },
    secret: options.secret ?? (async () => ({ password: fake.password })),
    access: typeof access === "function" ? access : () => access,
    hooks: options.hooks,
  });
}

/** A stored webdav profile for the pure write-access rules and the probe, with an optional probe result. */
export async function davProfile(port: number, over: { root?: string; probe?: Partial<ProbeResult> | null; pin?: { sha256: string; certPem: string } | null; consent?: boolean } = {}): Promise<ConnectionProfile> {
  const root = over.root ?? "/";
  const target = await targetDigest({ protocol: "webdav", host: "127.0.0.1", port, root });
  const probe = over.probe === null || over.probe === undefined ? null : {
    at: "2026-11-29T00:00:00.000Z", target, server: "FakeDav/1", etag: null, atomicCreate: true, atomicReplace: true, versioning: null, ...over.probe,
  };
  return ConnectionProfile.parse({
    protocol: "webdav", id: "5b568675-f842-4a96-83e0-78ae53d96024", name: "Fixture", host: "127.0.0.1", port, username: "dav-user", root,
    tls: "required", tlsPin: over.pin ?? null, checkWindowConsent: over.consent ?? false, secretRef: null, target, createdAt: "2026-11-29T00:00:00.000Z", probe,
  });
}
