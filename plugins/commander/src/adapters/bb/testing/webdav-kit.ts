import type { WriteAccess } from "../../../core/connection-profile.ts";
import type { Endpoint } from "../../../core/model.ts";
import type { DavHooks } from "../webdav-client.ts";
import { createWebdavProvider, type WebdavProvider } from "../webdav-provider.ts";
import type { FakeDav } from "./fake-webdav-server.ts";

/** Shared pieces of the WebDAV tests: an endpoint, write-access presets and a provider on a fake or a real server. */
// "webdav" joins ProviderKind in the shared protocol-registry commit; until then the tests name it through a cast.
export const DAV_ENDPOINT = {
  id: "webdav:5b568675-f842-4a96-83e0-78ae53d96024", provider: "webdav", label: "dav", machine: "127.0.0.1:0", hostId: null, readOnly: false, caseSensitive: true,
} as unknown as Endpoint;

/** A fresh probe proved atomic create (MOVE Overwrite: F) and atomic replace (a conditional MOVE). */
export const ATOMIC: WriteAccess = { state: "atomic", write: true, window: false, atomicReplace: true };
/** The probe proved the create only: the server does not honour conditions. */
export const CREATE_ONLY: WriteAccess = { state: "atomic", write: true, window: false, atomicReplace: false };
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
