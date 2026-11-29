import type { WriteAccess } from "../../../core/connection-profile.ts";
import type { Endpoint } from "../../../core/model.ts";
import { createFtpProvider, type FtpProvider, type UnprovenStore } from "../ftp-provider.ts";
import type { FtpHooks } from "../ftp-session.ts";
import type { FakeFtpServer } from "./fake-ftp-server.ts";

/** Shared pieces of the FTP tests: an endpoint, write-access presets and a provider on a fake or a real server. */
export const FTP_ENDPOINT: Endpoint = {
  id: "ftp:5b568675-f842-4a96-83e0-78ae53d96024", provider: "ftp", label: "fixture", machine: "127.0.0.1:0", hostId: null, readOnly: false, caseSensitive: true,
};

/** The owner's check-window consent. */
export const WINDOW: WriteAccess = { state: "window", write: true, window: true, atomicReplace: false };
/** No consent, no probe. */
export const READ_ONLY: WriteAccess = { state: "unverified", write: false, window: false, atomicReplace: false };

export interface MakeOptions {
  access?: WriteAccess;
  /** The pin to hold the server to; `null` for the system trust store (a self-signed fixture then fails). */
  pin?: string | null;
  tls?: "explicit" | "implicit" | "none";
  plaintextConsent?: boolean;
  hooks?: FtpHooks;
  password?: string;
  root?: string;
  now?: () => Date;
  unproven?: UnprovenStore;
  lockTimeoutMs?: number;
}

export function makeFtpProvider(fake: Pick<FakeFtpServer, "port" | "certPem" | "pin">, options: MakeOptions = {}): FtpProvider {
  const pin = options.pin === undefined ? fake.pin : options.pin;
  return createFtpProvider({
    endpoint: FTP_ENDPOINT,
    config: {
      host: "127.0.0.1", port: fake.port, root: options.root ?? "/", username: "fixture-user", tls: options.tls ?? "explicit",
      tlsPin: pin === null ? null : { sha256: pin, certPem: fake.certPem }, plaintextConsent: options.plaintextConsent ?? false,
    },
    secret: async () => ({ password: options.password ?? "fixture-password" }),
    access: () => options.access ?? WINDOW,
    hooks: options.hooks,
    now: options.now,
    ...(options.lockTimeoutMs ? { lockTimeoutMs: options.lockTimeoutMs } : {}),
    ...(options.unproven ? { unproven: options.unproven } : {}),
  });
}
