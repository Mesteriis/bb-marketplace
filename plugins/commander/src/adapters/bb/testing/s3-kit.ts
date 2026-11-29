import { ConnectionProfile, targetDigest, writeAccess, type ProbeResult, type WriteAccess } from "../../../core/connection-profile.ts";
import type { Endpoint } from "../../../core/model.ts";
import { createS3Provider, type S3Provider } from "../s3-provider.ts";
import type { TransportHooks } from "../s3-client.ts";
import type { FakeS3 } from "./fake-s3-server.ts";

/** Shared pieces of the S3 tests: an endpoint, write-access presets and a provider on a fake or a real server. */
export const S3_ENDPOINT: Endpoint = {
  id: "s3:5b568675-f842-4a96-83e0-78ae53d96024", provider: "s3", label: "bucket", machine: "127.0.0.1:0", hostId: null, readOnly: false, caseSensitive: true,
};

/** What a fresh probe that proved atomic create and replace gives. */
export const ATOMIC: WriteAccess = { state: "atomic", write: true, window: false, atomicReplace: true };
/** The owner's check-window consent, no usable probe. */
export const WINDOW: WriteAccess = { state: "window", write: true, window: true, atomicReplace: false };
export const READ_ONLY: WriteAccess = { state: "unverified", write: false, window: false, atomicReplace: false };

export interface MakeOptions {
  access?: WriteAccess | ((observed: { server?: string | null }) => WriteAccess);
  pin?: string | null;
  hooks?: TransportHooks;
  secret?: () => Promise<{ secretAccessKey: string }>;
  host?: string;
  port?: number;
  accessKeyId?: string;
}

export function makeS3Provider(fake: Pick<FakeS3, "port" | "bucket" | "certPem" | "pin">, options: MakeOptions = {}): S3Provider {
  const access = options.access ?? ATOMIC;
  const pin = options.pin === undefined ? fake.pin : options.pin;
  return createS3Provider({
    endpoint: S3_ENDPOINT,
    config: {
      host: options.host ?? "127.0.0.1", port: options.port ?? fake.port, bucket: fake.bucket, region: "us-east-1",
      accessKeyId: options.accessKeyId ?? "AKIDFIXTURE", tlsPin: pin === null ? null : { sha256: pin, certPem: fake.certPem },
    },
    secret: options.secret ?? (async () => ({ secretAccessKey: "fixture-secret" })),
    access: typeof access === "function" ? access : () => access,
    hooks: options.hooks,
  });
}

/** A stored s3 profile for the pure write-access rules, with an optional probe. */
export async function s3Profile(port: number, over: { probe?: Partial<ProbeResult> | null; consent?: boolean; target?: string } = {}): Promise<ConnectionProfile> {
  const target = over.target ?? await targetDigest({ protocol: "s3", host: "127.0.0.1", port, bucket: "bucket" });
  const probe = over.probe === null || over.probe === undefined ? null : {
    at: "2026-11-28T00:00:00.000Z", target, server: "FakeS3/1", etag: null, atomicCreate: true, atomicReplace: true, versioning: null, ...over.probe,
  };
  return ConnectionProfile.parse({
    protocol: "s3", id: "5b568675-f842-4a96-83e0-78ae53d96024", name: "Fixture", host: "127.0.0.1", port, username: "AKIDFIXTURE", bucket: "bucket",
    region: "us-east-1", tls: "required", tlsPin: null, checkWindowConsent: over.consent ?? false, secretRef: null, target,
    createdAt: "2026-11-28T00:00:00.000Z", probe,
  });
}

export const accessOf = (profile: ConnectionProfile) => (observed: { server?: string | null }) => writeAccess(profile, observed);
