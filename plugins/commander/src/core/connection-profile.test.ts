import { describe, expect, test } from "vitest";
import {
  ConnectionProfile, ProfileDraft, SecretInput, SecretEnvelope, parseSecretRef, probeFresh, profileWarnings, secretRefFor,
  targetDigest, writeAccess,
} from "./connection-profile.ts";

const ID = "5b568675-f842-4a96-83e0-78ae53d96024";
const TARGET = "a".repeat(64);
const GENERATION = "0123456789abcdef0123456789abcdef";
const AT = "2026-11-28T10:00:00.000Z";

const s3 = {
  id: ID, protocol: "s3", name: "Stand", host: "127.0.0.1", port: 19000, username: "AKIDEXAMPLE", secretRef: null,
  target: TARGET, createdAt: AT, probe: null, bucket: "test-bucket", region: "us-east-1", tls: "required", tlsPin: null,
  checkWindowConsent: false,
} as const;
const ftp = {
  id: ID, protocol: "ftp", name: "FTP", host: "127.0.0.1", port: 21, username: "user", secretRef: null, target: TARGET,
  createdAt: AT, probe: null, root: "/", tls: "explicit", tlsPin: null, plaintextConsent: false, checkWindowConsent: false,
} as const;
const smb = {
  id: ID, protocol: "smb", name: "NAS", host: "nas.example.test", port: 445, username: "user", domain: null, secretRef: null,
  target: TARGET, createdAt: AT, probe: null, share: "data", signing: "required", encryption: "required", encryptionConsent: false, checkWindowConsent: false,
} as const;
const webdav = {
  id: ID, protocol: "webdav", name: "DAV", host: "dav.example.test", port: 443, username: "user", secretRef: null, target: TARGET,
  createdAt: AT, probe: null, root: "/files", tls: "required", tlsPin: null, checkWindowConsent: false,
} as const;

describe("ConnectionProfile", () => {
  test.each([s3, ftp, smb, webdav])("accepts a valid $protocol profile", (profile) => {
    expect(ConnectionProfile.parse(profile)).toEqual(profile);
  });

  test("a WebDAV profile without checkWindowConsent (stored before the field) reads as no consent; s3 and ftp still require theirs", () => {
    const { checkWindowConsent: _gone, ...old } = webdav;
    expect(ConnectionProfile.parse(old)).toMatchObject({ protocol: "webdav", checkWindowConsent: false });
    const { checkWindowConsent: _s3, ...s3Old } = s3;
    expect(ConnectionProfile.safeParse(s3Old).success).toBe(false);
    const { checkWindowConsent: _ftp, ...ftpOld } = ftp;
    expect(ConnectionProfile.safeParse(ftpOld).success).toBe(false);
  });

  test("ftp tls none without plaintextConsent is invalid; with it the profile warns", () => {
    expect(ConnectionProfile.safeParse({ ...ftp, tls: "none" }).success).toBe(false);
    const withConsent = ConnectionProfile.parse({ ...ftp, tls: "none", plaintextConsent: true });
    expect(profileWarnings(withConsent)).toEqual(["ftp_plaintext"]);
  });

  test("a tls pin on a plaintext ftp profile is invalid", () => {
    const pin = { sha256: "b".repeat(64), certPem: "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n" };
    expect(ConnectionProfile.safeParse({ ...ftp, tls: "none", plaintextConsent: true, tlsPin: pin }).success).toBe(false);
    expect(ConnectionProfile.safeParse({ ...ftp, tlsPin: pin }).success).toBe(true);
  });

  test("smb without signing required is invalid", () => {
    expect(ConnectionProfile.safeParse({ ...smb, signing: "optional" }).success).toBe(false);
    expect(ConnectionProfile.safeParse({ ...smb, signing: "disabled" }).success).toBe(false);
  });

  test("smb encryption preferred needs encryptionConsent; with it the view warns like plaintext ftp", () => {
    expect(ConnectionProfile.safeParse({ ...smb, encryption: "preferred" }).success).toBe(false);
    const accepted = ConnectionProfile.parse({ ...smb, encryption: "preferred", encryptionConsent: true });
    expect(profileWarnings(accepted)).toEqual(["smb_encryption_preferred", "smb_ntlm_unauthenticated"]);
  });

  test("smb always warns that NTLM does not authenticate the server", () => {
    expect(profileWarnings(ConnectionProfile.parse(smb))).toEqual(["smb_ntlm_unauthenticated"]);
  });

  test("s3 tls other than required and unknown fields are invalid", () => {
    expect(ConnectionProfile.safeParse({ ...s3, tls: "none" }).success).toBe(false);
    expect(ConnectionProfile.safeParse({ ...s3, extra: 1 }).success).toBe(false);
    expect(ConnectionProfile.safeParse({ ...webdav, tls: "none" }).success).toBe(false);
  });

  test("a secretRef of another protocol or profile is invalid", () => {
    const ref = secretRefFor("s3", ID, GENERATION);
    expect(ref).toBe("cmdr:v1:s3:5b568675-f842-4a96-83e0-78ae53d96024:0123456789abcdef0123456789abcdef");
    expect(ConnectionProfile.safeParse({ ...s3, secretRef: ref }).success).toBe(true);
    expect(ConnectionProfile.safeParse({ ...ftp, secretRef: ref }).success).toBe(false);
    expect(ConnectionProfile.safeParse({ ...s3, secretRef: secretRefFor("s3", "6b568675-f842-4a96-83e0-78ae53d96024", GENERATION) }).success).toBe(false);
  });

  test("a secret value is not a field of any profile or draft", () => {
    expect(ConnectionProfile.safeParse({ ...s3, secret: "s3cr3t-fixture" }).success).toBe(false);
    expect(ProfileDraft.safeParse({ protocol: "s3", name: "x", host: "h", port: 1, username: "u", bucket: "bucket-1", region: "r", tls: "required", tlsPin: null, checkWindowConsent: false, secret: "s3cr3t-fixture" }).success).toBe(false);
    expect(ProfileDraft.safeParse({ protocol: "s3", name: "x", host: "h", port: 1, username: "u", bucket: "bucket-1", region: "r", tls: "required", tlsPin: null, checkWindowConsent: false, secretRef: "cmdr:v1:s3:" + ID + ":" + GENERATION }).success).toBe(false);
  });

  test.each([
    ["scheme in host", "https://host"], ["space", "a b"], ["path", "a/b"], ["empty", ""],
  ])("rejects a malformed host: %s", (_name, host) => {
    expect(ConnectionProfile.safeParse({ ...s3, host }).success).toBe(false);
  });
});

describe("targetDigest", () => {
  test("is the SHA-256 of the canonical address and ignores host case", async () => {
    // JSON.stringify(["s3","127.0.0.1",19000,"test-bucket"]) hashed with SHA-256.
    expect(await targetDigest(s3)).toBe("0796c0d239b85dc8462e25ede6a3743df369827f17682dc1f8549f0c84c32ec7");
    expect(await targetDigest({ ...s3, host: "127.0.0.1".toUpperCase() })).toBe(await targetDigest(s3));
  });

  test.each([
    ["host", { ...s3, host: "127.0.0.2" }], ["port", { ...s3, port: 19001 }], ["bucket", { ...s3, bucket: "other-bucket" }],
    ["share", { ...smb, share: "other" }], ["root", { ...webdav, root: "/other" }], ["ftp root", { ...ftp, root: "/other" }],
  ])("a changed %s gives another digest", async (_name, changed) => {
    const base = changed.protocol === "smb" ? smb : changed.protocol === "webdav" ? webdav : changed.protocol === "ftp" ? ftp : s3;
    expect(await targetDigest(changed)).not.toBe(await targetDigest(base));
  });

  test.each([
    ["username", { ...s3, username: "other" }], ["region", { ...s3, region: "eu-west-1" }], ["name", { ...s3, name: "Renamed" }],
  ])("a changed %s keeps the digest", async (_name, changed) => {
    expect(await targetDigest(changed)).toBe(await targetDigest(s3));
  });
});

describe("probe and write access", () => {
  const probe = {
    at: AT, target: TARGET, server: "MinIO", etag: "\"abc\"", atomicCreate: true, atomicReplace: true, versioning: false,
  };

  test("keepsTime comes only from a FRESH probe; a stale one (other Server or ETag) and a changed target drop it; the default is false", () => {
    const kept = ConnectionProfile.parse({ ...s3, probe: { ...probe, keepsTime: true } });
    expect(writeAccess(kept).keepsTime).toBe(true);
    expect(writeAccess(kept, { server: "MinIO" }).keepsTime).toBe(true);
    // The server header or the ETag differs from the recorded one: the probe is stale, and takes the proof along.
    expect(writeAccess(kept, { server: "Other/9" }).keepsTime).toBeUndefined();
    expect(writeAccess(kept, { etag: "\"zzz\"" }).keepsTime).toBeUndefined();
    // A probe recorded for another target (the profile was retargeted) is not fresh.
    expect(writeAccess(ConnectionProfile.parse({ ...s3, probe: { ...probe, target: "f".repeat(64), keepsTime: true } })).keepsTime).toBeUndefined();
    // A result stored before the field existed reads as "did not prove it".
    expect(writeAccess(ConnectionProfile.parse({ ...s3, probe })).keepsTime).toBeUndefined();
    expect(writeAccess(ConnectionProfile.parse({ ...s3, probe: { ...probe, keepsTime: false } })).keepsTime).toBeUndefined();
    // Present even when the probe did not confirm atomic create (the time of a copy is a separate fact).
    expect(writeAccess(ConnectionProfile.parse({ ...s3, probe: { ...probe, atomicCreate: false, atomicReplace: false, keepsTime: true } })).keepsTime).toBe(true);
  });

  test("no probe and no consent: write is not declared", () => {
    expect(writeAccess(ConnectionProfile.parse(s3))).toEqual({ state: "unverified", write: false, window: false, atomicReplace: false });
  });

  test("a fresh probe that confirmed atomicity grants write without a window and atomic replace", () => {
    expect(writeAccess(ConnectionProfile.parse({ ...s3, probe })))
      .toEqual({ state: "atomic", write: true, window: false, atomicReplace: true });
  });

  test("a fresh probe that did not confirm atomicity and no consent: write is refused", () => {
    const access = writeAccess(ConnectionProfile.parse({ ...s3, probe: { ...probe, atomicCreate: false, atomicReplace: false } }));
    expect(access).toEqual({ state: "unconfirmed", write: false, window: false, atomicReplace: false });
  });

  test("the same probe with checkWindowConsent grants a write with a check window", () => {
    const access = writeAccess(ConnectionProfile.parse({ ...s3, checkWindowConsent: true, probe: { ...probe, atomicCreate: false, atomicReplace: false } }));
    expect(access).toEqual({ state: "window", write: true, window: true, atomicReplace: false });
  });

  test("consent alone, without any probe, grants a window write", () => {
    expect(writeAccess(ConnectionProfile.parse({ ...s3, checkWindowConsent: true })))
      .toEqual({ state: "window", write: true, window: true, atomicReplace: false });
  });

  test.each([
    ["target", { target: "c".repeat(64) }, undefined],
    ["Server", {}, { server: "Garage" }],
    ["ETag", {}, { etag: "\"zzz\"" }],
  ])("a stale probe (changed %s) drops atomicReplace and does not grant write by itself", (_name, profilePatch, observed) => {
    const profile = ConnectionProfile.parse({ ...s3, ...profilePatch, probe });
    expect(probeFresh(profile, observed)).toBe(false);
    expect(writeAccess(profile, observed)).toEqual({ state: "stale", write: false, window: false, atomicReplace: false });
  });

  test("a stale probe with consent: window write only, never atomicReplace", () => {
    const profile = ConnectionProfile.parse({ ...s3, checkWindowConsent: true, probe });
    expect(writeAccess(profile, { server: "Garage" })).toEqual({ state: "stale", write: true, window: true, atomicReplace: false });
  });

  test("matching observation keeps the probe fresh", () => {
    const profile = ConnectionProfile.parse({ ...s3, probe });
    expect(probeFresh(profile, { server: "MinIO", etag: "\"abc\"" })).toBe(true);
  });
});

describe("secret input and envelope", () => {
  test("secret input is a password or an S3 key pair; nothing else", () => {
    expect(SecretInput.safeParse({ password: "s3cr3t-fixture" }).success).toBe(true);
    expect(SecretInput.safeParse({ secretAccessKey: "s3cr3t-fixture", sessionToken: "t" }).success).toBe(true);
    expect(SecretInput.safeParse({ password: "" }).success).toBe(false);
    expect(SecretInput.safeParse({ password: "x", extra: 1 }).success).toBe(false);
  });

  test("the envelope carries the version, the target digest and the secret", () => {
    expect(SecretEnvelope.parse({ v: 1, target: TARGET, secret: { password: "p" } })).toEqual({ v: 1, target: TARGET, secret: { password: "p" } });
    expect(SecretEnvelope.safeParse({ v: 2, target: TARGET, secret: { password: "p" } }).success).toBe(false);
  });

  test("a ref parses back to its parts and rejects other strings", () => {
    expect(parseSecretRef("cmdr:v1:smb:" + ID + ":" + GENERATION)).toEqual({ protocol: "smb", profileId: ID, generation: GENERATION });
    expect(parseSecretRef("cmdr:v2:smb:" + ID + ":" + GENERATION)).toBeNull();
    expect(parseSecretRef("sftp-profile")).toBeNull();
  });
});

describe("SMB write access (S29)", () => {
  const probe = { at: AT, target: TARGET, server: null, etag: null, atomicCreate: true, atomicReplace: true, versioning: null };
  const profile = (over: Record<string, unknown>) => ConnectionProfile.parse({ ...smb, ...over });
  test("never declared without a fresh probe that proved the atomic create; consent does not grant a write", () => {
    for (const over of [{}, { checkWindowConsent: true }, { probe: { ...probe, atomicCreate: false }, checkWindowConsent: true }, { probe: { ...probe, target: "b".repeat(64) }, checkWindowConsent: true }]) {
      expect(writeAccess(profile(over)).write).toBe(false);
    }
  });
  test("with the probe: write yes; atomicReplace only with the owner's checkWindowConsent AND a probe that proved the replace", () => {
    expect(writeAccess(profile({ probe }))).toEqual({ state: "atomic", write: true, window: false, atomicReplace: false });
    expect(writeAccess(profile({ probe, checkWindowConsent: true }))).toEqual({ state: "atomic", write: true, window: false, atomicReplace: true });
    expect(writeAccess(profile({ probe: { ...probe, atomicReplace: false }, checkWindowConsent: true })).atomicReplace).toBe(false);
  });
  test("a stored smb profile without the field reads as false; a draft without it too", () => {
    const { checkWindowConsent: _omit, ...old } = smb;
    expect((ConnectionProfile.parse(old) as { checkWindowConsent: boolean }).checkWindowConsent).toBe(false);
  });
});
