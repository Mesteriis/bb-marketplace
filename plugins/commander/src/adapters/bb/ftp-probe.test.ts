// The owner's check of an FTP profile (profile_test): no trial write, the certificate to pin, the pin on both channels, FEAT, the root listing.
import { afterEach, describe, expect, it } from "vitest";
import { capabilityMatrix } from "../../core/capability-matrix.ts";
import { ConnectionProfile, targetDigest, writeAccess } from "../../core/connection-profile.ts";
import { createFtpChecker, fetchExplicitCertificate } from "./ftp-probe.ts";
import { createFtpEndpointProvider, ftpProtocol } from "./ftp-endpoint.ts";
import { startFakeFtpServer, type FakeFtpOptions, type FakeFtpServer } from "./testing/fake-ftp-server.ts";

const signal = () => new AbortController().signal;
const servers: FakeFtpServer[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });

async function profileOn(fake: FakeFtpServer, over: Record<string, unknown> = {}) {
  const target = await targetDigest({ protocol: "ftp", host: "127.0.0.1", port: fake.port, root: "/" });
  return ConnectionProfile.parse({
    protocol: "ftp", id: "5b568675-f842-4a96-83e0-78ae53d96024", name: "Fixture", host: "127.0.0.1", port: fake.port, username: "fixture-user", root: "/",
    tls: "explicit", tlsPin: { sha256: fake.pin, certPem: fake.certPem }, plaintextConsent: false, checkWindowConsent: false, secretRef: null, target,
    createdAt: "2026-11-29T00:00:00.000Z", probe: null, ...over,
  }) as Extract<ConnectionProfile, { protocol: "ftp" }>;
}
async function start(options: FakeFtpOptions = {}) {
  const fake = await startFakeFtpServer(options);
  servers.push(fake);
  return fake;
}
const KEY = ".commander-probe-7f1c2b34-0a5d-4e6f-9b8c-1d2e3f4a5b6c";

describe("profile check", () => {
  it("connects, signs in, reads FEAT, lists the root, writes nothing, and says there is no atomic create", async () => {
    const fake = await start({ files: { "/a.txt": { data: "x" } } });
    const outcome = await createFtpChecker().probe({ profile: await profileOn(fake), secret: { password: "fixture-password" }, probeKey: KEY, signal: signal() });
    expect(outcome.steps).toEqual([
      { id: "tls_control", ok: true }, { id: "prot_p", ok: true }, { id: "login", ok: true },
      { id: "feat_epsv", ok: true }, { id: "feat_mdtm", ok: true }, { id: "feat_mfmt", ok: false }, { id: "feat_mlst", ok: false },
      { id: "tls_data", ok: true }, { id: "list_root", ok: true }, { id: "atomic_create", ok: false },
    ]);
    expect(outcome.cleanup).toBe("none");
    expect(outcome.observed).toEqual({ server: "fixture ready", etag: null, atomicCreate: false, atomicReplace: false, versioning: null, keepsTime: false });
    expect(outcome.tls?.sha256).toBe(fake.pin);
    expect(outcome.tls?.selfSigned).toBe(true);
    const verbs = fake.commands().map((command) => command.split(" ")[0]);
    for (const writing of ["STOR", "APPE", "MKD", "DELE", "RMD", "RNFR", "RNTO", "MFMT"]) expect(verbs).not.toContain(writing);
    expect(fake.commands().some((command) => /^MDTM \d{14} /.test(command))).toBe(false);
  });

  it("a server that advertises MFMT: the check says keepsTime", async () => {
    const fake = await start({ features: { mfmt: true } });
    const outcome = await createFtpChecker().probe({ profile: await profileOn(fake), secret: { password: "fixture-password" }, probeKey: KEY, signal: signal() });
    expect(outcome.observed?.keepsTime).toBe(true);
  });

  it("a pin that is not the server's: no credentials, and the owner gets the certificate to pin", async () => {
    const fake = await start();
    const profile = await profileOn(fake, { tlsPin: { sha256: "11".repeat(32), certPem: fake.certPem } });
    const outcome = await createFtpChecker().probe({ profile, secret: { password: "fixture-password" }, probeKey: KEY, signal: signal() });
    expect(outcome.steps).toEqual([{ id: "tls", ok: false }]);
    expect(outcome.observed).toBeNull();
    expect(outcome.tls?.sha256).toBe(fake.pin);
    expect(fake.credentials()).toBe(0);
    expect(fake.logins()).toBe(0);
  });

  it("a data channel with another leaf is reported as a failed data-channel step, not as a silent empty root", async () => {
    const fake = await start({ dataCertificate: "other" });
    const outcome = await createFtpChecker().probe({ profile: await profileOn(fake), secret: { password: "fixture-password" }, probeKey: KEY, signal: signal() });
    expect(outcome.steps.at(-1)).toEqual({ id: "tls_data", ok: false });
    expect(outcome.observed).toBeNull();
    expect(fake.contentBytes()).toBe(0);
  });

  it("a server without the root listing right: the step says so", async () => {
    const fake = await start();
    const profile = await profileOn(fake, { root: "/missing" });
    const outcome = await createFtpChecker().probe({ profile, secret: { password: "fixture-password" }, probeKey: KEY, signal: signal() });
    expect(outcome.steps).toContainEqual({ id: "list_root", ok: false });
  });

  it("the certificate of an explicit-FTPS server is read with no credential sent", async () => {
    const fake = await start();
    const candidate = await fetchExplicitCertificate("127.0.0.1", fake.port, signal());
    expect(candidate.sha256).toBe(fake.pin);
    expect(fake.credentials() + fake.logins()).toBe(0);
  });

  it("no secret: credential_missing, nothing connected", async () => {
    const fake = await start();
    await expect(createFtpChecker().probe({ profile: await profileOn(fake), secret: null, probeKey: KEY, signal: signal() })).rejects.toMatchObject({ code: "auth_failed", reason: "credential_missing" });
    expect(fake.connections()).toBe(0);
  });
});

describe("registry entry and matrix", () => {
  it("is the protocol ftp, with a checker that supports only ftp", () => {
    expect(ftpProtocol.kind).toBe("ftp");
    expect(ftpProtocol.checker.probe).toBeTypeOf("function");
  });

  it("the provider's consent follows the profile at every use, and a target change refuses the secret", async () => {
    const fake = await start();
    let current = await profileOn(fake);
    const profiles = { profile: () => current, secret: async () => ({ password: "fixture-password" }) };
    const provider = createFtpEndpointProvider({ id: `ftp:${current.id}`, uuid: current.id, profile: current, profiles });
    expect([...provider.capabilities].sort()).toEqual(["list", "mkdir", "read", "seek", "stat"]);
    current = await profileOn(fake, { checkWindowConsent: true });
    expect([...provider.capabilities].sort()).toEqual(["list", "mkdir", "read", "remove", "rename", "seek", "stat", "write"]);
    current = await profileOn(fake, { target: "f".repeat(64) });
    await expect(provider.stat({ segments: [{ t: "a" }] }, signal())).rejects.toMatchObject({ code: "changed_since_plan" });
    provider.close();
    expect(fake.logins()).toBe(0);
  });

  it("the matrix: write, remove and rename are conditional with the consent and absent without it; atomicReplace never", async () => {
    const fake = await start();
    const read = await profileOn(fake);
    const consent = await profileOn(fake, { checkWindowConsent: true });
    const cell = (profile: typeof read, name: string) => capabilityMatrix({ protocol: "ftp", write: writeAccess(profile) })!.rows.find((row) => row.capability === name)!.cell;
    expect(cell(read, "write")).toEqual({ state: "no", note: "ftp_consent_needed" });
    expect(cell(consent, "write")).toEqual({ state: "conditional", note: "check_window" });
    expect(cell(consent, "rename").state).toBe("conditional");
    expect(cell(consent, "remove").state).toBe("conditional");
    expect(cell(consent, "atomicReplace")).toEqual({ state: "no", note: "ftp_no_atomic" });
    expect(cell(consent, "mkdir").state).toBe("yes");
    expect(capabilityMatrix({ protocol: "ftp", write: writeAccess(read) })!.time).toEqual([
      { id: "version", value: "none" }, { id: "precision", value: "min_or_s" }, { id: "copy_time", value: "kept_by_mdtm" },
    ]);
  });
});
