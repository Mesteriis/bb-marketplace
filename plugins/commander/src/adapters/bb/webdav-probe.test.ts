import { afterEach, describe, expect, it } from "vitest";
import type { ConnectionProfile } from "../../core/connection-profile.ts";
import { startFakeDav, type FakeDav, type FakeDavOptions } from "./testing/fake-webdav-server.ts";
import { davProfile } from "./testing/webdav-kit.ts";
import { createWebdavChecker } from "./webdav-probe.ts";

const KEY = ".commander-probe-7f1c2b34-0a5d-4e6f-9b8c-1d2e3f4a5b6c";
const signal = () => new AbortController().signal;
const servers: FakeDav[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });

async function run(options: FakeDavOptions = {}, pin?: "wrong", prepare?: (fake: FakeDav) => void) {
  const fake = await startFakeDav({ deadProperties: true, ocMtime: true, ...options });
  servers.push(fake);
  prepare?.(fake);
  const base = await davProfile(fake.port);
  const profile = { ...base, tlsPin: { sha256: pin === "wrong" ? "0".repeat(64) : fake.pin, certPem: fake.certPem } } as ConnectionProfile;
  const outcome = await createWebdavChecker().probe({ profile, secret: { password: fake.password }, probeKey: KEY, signal: signal() });
  return { fake, outcome };
}

const stepsOf = (outcome: Awaited<ReturnType<typeof run>>["outcome"]) => Object.fromEntries(outcome.steps.map((step) => [step.id, step.ok]));

describe("owner profile_test of a WebDAV profile", () => {
  it("an Apache-like server (conditions on If, ETag, dead properties): atomic create and replace, conditional delete; nothing is left", async () => {
    const { fake, outcome } = await run();
    expect(outcome.observed).toMatchObject({ server: "FakeDav/1", atomicCreate: true, atomicReplace: true, atomicDelete: true, versioning: null });
    expect(stepsOf(outcome)).toEqual({
      etag: true, move_create: true, put_conditional: true, move_conditional: true, delete_conditional: true, mtime_kept: true, cleanup: true,
    });
    expect(outcome.cleanup).toBe("removed");
    expect(fake.list()).toEqual([]);
    expect(outcome.tls).toMatchObject({ sha256: fake.pin, selfSigned: true });
  });

  it("a server with ETags that answers every If with 412 (Go x/net/webdav, rclone): create is atomic, replace and delete are not", async () => {
    const { fake, outcome } = await run({ conditions: "always412", deadProperties: false, ocMtime: false });
    expect(outcome.observed).toMatchObject({ atomicCreate: true, atomicReplace: false, atomicDelete: false });
    expect(stepsOf(outcome)).toMatchObject({ etag: true, move_create: true, put_conditional: false, move_conditional: false, delete_conditional: false, mtime_kept: false });
    expect(outcome.cleanup).toBe("removed");
    expect(fake.list()).toEqual([]);
  });

  it("a server that takes any condition and writes: nothing conditional is believed, the content is read back after each answer", async () => {
    const { fake, outcome } = await run({ conditions: "ignore" });
    expect(outcome.observed).toMatchObject({ atomicCreate: true, atomicReplace: false, atomicDelete: false });
    expect(stepsOf(outcome)).toMatchObject({ put_conditional: false, move_conditional: false, delete_conditional: false });
    expect(outcome.cleanup).toBe("removed");
    expect(fake.list()).toEqual([]);
  });

  it("a server without an ETag: no atomicReplace and no conditional delete, whatever it says about conditions", async () => {
    const { fake, outcome } = await run({ etag: "none" });
    expect(outcome.observed).toMatchObject({ etag: null, atomicCreate: true, atomicReplace: false, atomicDelete: false });
    expect(stepsOf(outcome).etag).toBe(false);
    expect(outcome.cleanup).toBe("removed");
    expect(fake.list()).toEqual([]);
  });

  it("a server that overwrites on MOVE Overwrite: F has no atomic create: nothing may be written there", async () => {
    const { fake, outcome } = await run({ ignoreOverwrite: true });
    expect(outcome.observed).toMatchObject({ atomicCreate: false });
    expect(stepsOf(outcome).move_create).toBe(false);
    expect(outcome.cleanup).toBe("removed");
    expect(fake.list()).toEqual([]);
  });

  it("a name that is already taken is never overwritten and never removed: the probe stops before any write", async () => {
    const fake = await startFakeDav();
    servers.push(fake);
    fake.write("/" + KEY, "somebody-elses-bytes");
    const base = await davProfile(fake.port);
    const profile = { ...base, tlsPin: { sha256: fake.pin, certPem: fake.certPem } } as ConnectionProfile;
    await expect(createWebdavChecker().probe({ profile, secret: { password: fake.password }, probeKey: KEY, signal: signal() })).rejects.toMatchObject({ code: "already_exists" });
    expect(fake.read("/" + KEY)?.toString()).toBe("somebody-elses-bytes");
    expect(fake.log.filter((entry) => ["PUT", "MOVE", "DELETE", "MKCOL", "PROPPATCH"].includes(entry.method))).toHaveLength(0);
  });

  it("a wrong pin: tls_rejected, no request and no credentials reached the server", async () => {
    const fake = await startFakeDav();
    servers.push(fake);
    const base = await davProfile(fake.port);
    const profile = { ...base, tlsPin: { sha256: "0".repeat(64), certPem: fake.certPem } } as ConnectionProfile;
    await expect(createWebdavChecker().probe({ profile, secret: { password: fake.password }, probeKey: KEY, signal: signal() })).rejects.toMatchObject({ code: "connection_failed", reason: "tls_rejected" });
    expect(fake.credentials()).toBe(0);
    expect(fake.log).toHaveLength(0);
  });

  it("a read-only account: the first write fails and its answer is the owner's answer; nothing is left", async () => {
    const fake = await startFakeDav({ readOnly: true });
    servers.push(fake);
    const base = await davProfile(fake.port);
    const profile = { ...base, tlsPin: { sha256: fake.pin, certPem: fake.certPem } } as ConnectionProfile;
    await expect(createWebdavChecker().probe({ profile, secret: { password: fake.password }, probeKey: KEY, signal: signal() })).rejects.toMatchObject({ code: "permission_denied" });
    expect(fake.list()).toEqual([]);
  });

  it("a server that redirects: the probe is refused at once and nothing, no credentials either, reaches the other address", async () => {
    const elsewhere = await startFakeDav();
    servers.push(elsewhere);
    const redirecting = await startFakeDav({ redirectTo: `https://127.0.0.1:${elsewhere.port}` });
    servers.push(redirecting);
    const base = await davProfile(redirecting.port);
    const profile = { ...base, tlsPin: { sha256: redirecting.pin, certPem: redirecting.certPem } } as ConnectionProfile;
    await expect(createWebdavChecker().probe({ profile, secret: { password: redirecting.password }, probeKey: KEY, signal: signal() })).rejects.toMatchObject({ code: "connection_failed" });
    expect([elsewhere.credentials(), elsewhere.log.length]).toEqual([0, 0]);
    expect(redirecting.log.filter((entry) => ["PUT", "MOVE", "DELETE"].includes(entry.method))).toHaveLength(0);
  });

  it("supports only the webdav protocol", () => {
    const checker = createWebdavChecker();
    expect([checker.supports("webdav"), checker.supports("s3"), checker.supports("smb"), checker.supports("ftp")]).toEqual([true, false, false, false]);
  });
});
