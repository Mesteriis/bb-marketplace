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
/** Go and rclone: ETags exist, `If` is answered 412 whatever it says, If-None-Match is ignored (the file is replaced). */
const GO_LIKE: FakeDavOptions = { conditions: "always412", ifNoneMatch: "ignore", deadProperties: false, ocMtime: false };

describe("owner profile_test of a WebDAV profile", () => {
  it("a server that honours every condition (strong ETags): atomic create, replace and delete; the trial files are removed", async () => {
    const { fake, outcome } = await run();
    expect(outcome.observed).toMatchObject({ server: "FakeDav/1", atomicCreate: true, atomicReplace: true, atomicDelete: true, versioning: null, keepsTime: true });
    expect(stepsOf(outcome)).toEqual({
      etag: true, move_create: true, put_create: true, put_conditional: true, move_source_conditional: true, move_conditional: true,
      delete_conditional: true, property_secret: true, mtime_kept: true, cleanup: true,
    });
    expect(outcome.cleanup).toBe("removed");
    expect(fake.list()).toEqual([]);
    expect(outcome.tls).toMatchObject({ sha256: fake.pin, selfSigned: true });
  });

  it("every DELETE of the probe carries the ETag of the answer that showed the body of the file", async () => {
    const { fake } = await run();
    const deletes = fake.log.filter((entry) => entry.method === "DELETE");
    expect(deletes.length).toBeGreaterThan(0);
    expect(deletes.every((entry) => /^<https:\/\/127\.0\.0\.1:\d+\/[^>]+> \(\[".+"\]\)$/.test(entry.headers.if ?? ""))).toBe(true);
  });

  it("Apache's weak-then-strong ETag and a server that keeps the time in a property: the probe binds it to the awaited strong tag and sees it kept", async () => {
    const { fake, outcome } = await run({ weakEtag: 1500, ocMtime: false });
    expect(outcome.observed).toMatchObject({ atomicCreate: true, keepsTime: true });
    expect(stepsOf(outcome)).toMatchObject({ mtime_kept: true });
    expect(fake.log.filter((entry) => entry.method === "PROPPATCH" && entry.headers.if !== undefined).every((entry) => !/\(\[W\//.test(entry.headers.if!))).toBe(true);
  }, 120_000);

  it("the source of the replacement keeps a weak tag for good while the destination is strong: move_conditional is not counted and no MOVE leaves t2", async () => {
    const { fake, outcome } = await run({ propfindEtag: (path) => path.endsWith(`${KEY}.t2`) ? 'W/"always-weak"' : undefined });
    expect(stepsOf(outcome)).toMatchObject({ move_conditional: false });
    expect(outcome.observed).toMatchObject({ atomicReplace: false });
    expect(fake.log.filter((entry) => entry.method === "MOVE" && entry.path.endsWith(`${KEY}.t2`))).toEqual([]);
  }, 120_000);

  it("an invalid ETag at the first PROPFIND of a file is taken as none and is not waited out (invalid is not weak: it does not turn valid), so no condition is built on it", async () => {
    // The destination's first looks answer a tag without quotes, the later ones a strong tag. A weak tag would be re-read until strong;
    // an invalid one is "no tag": strongTag() answers null at once and move_conditional is not counted.
    const { fake, outcome } = await run({ propfindEtag: (path, nth) => path.endsWith(KEY) && nth <= 3 ? "abc" : undefined });
    expect(stepsOf(outcome)).toMatchObject({ move_conditional: false });
    expect(fake.log.filter((entry) => entry.headers.if?.includes("([abc])"))).toEqual([]);
  }, 120_000);

  it("a server whose ETag moves with a property it was just given: the property is no binding the provider would accept, keepsTime is not true", async () => {
    const { outcome } = await run({ ocMtime: false, proppatchChangesEtag: true });
    expect(stepsOf(outcome)).toMatchObject({ mtime_kept: false });
    expect(outcome.observed).toMatchObject({ keepsTime: false });
  }, 120_000);

  it("a server whose ETags are no valid entity tags (no quotes, empty): no tag is a strong one, no conditional step is counted, nothing is sent with an If of such a tag", async () => {
    for (const rawEtag of ["abc", ""]) {
      const { fake, outcome } = await run({ rawEtag });
      expect(outcome.observed).toMatchObject({ atomicCreate: false, atomicReplace: false, atomicDelete: false });
      expect(stepsOf(outcome)).toMatchObject({ etag: false, put_conditional: false, move_source_conditional: false, move_conditional: false, delete_conditional: false });
      expect(fake.log.filter((entry) => entry.headers.if !== undefined && entry.headers.if.includes(rawEtag === "" ? "([])" : "([abc])"))).toEqual([]);
    }
  }, 120_000);

  it("Go or rclone (ETags, If answered 412, If-None-Match ignored): no atomic create, no replace, no delete; the files stay and the owner is told", async () => {
    const { fake, outcome } = await run(GO_LIKE);
    expect(outcome.observed).toMatchObject({ atomicCreate: false, atomicReplace: false, atomicDelete: false });
    expect(stepsOf(outcome)).toMatchObject({
      etag: true, move_create: true, put_create: false, put_conditional: false, move_source_conditional: false, move_conditional: false, delete_conditional: false, cleanup: false,
    });
    expect(outcome.cleanup).toBe("left");
    // Nothing was deleted: no conditional DELETE could be proven, so the probe's own files remain, named by the owner's path.
    expect(fake.log.filter((entry) => entry.method === "DELETE").every((entry) => entry.headers.if !== undefined)).toBe(true);
    expect(fake.list().length).toBeGreaterThan(0);
    expect(fake.list().every((path) => path.startsWith("/" + KEY))).toBe(true);
  });

  it("a server that ignores If-None-Match: the create is not atomic even when MOVE Overwrite: F is honoured", async () => {
    const { outcome } = await run({ ifNoneMatch: "ignore" });
    expect(stepsOf(outcome)).toMatchObject({ move_create: true, put_create: false });
    expect(outcome.observed).toMatchObject({ atomicCreate: false });
  });

  it("a server that takes any condition and writes: nothing conditional is believed, the content is read back after each answer", async () => {
    const { fake, outcome } = await run({ conditions: "ignore" });
    expect(outcome.observed).toMatchObject({ atomicCreate: false, atomicReplace: false, atomicDelete: false });
    expect(stepsOf(outcome)).toMatchObject({ put_conditional: false, move_source_conditional: false, move_conditional: false, delete_conditional: false });
    // The server would delete anything it is asked to (it ignores If): the probe's files are not deleted, they stay and are reported.
    expect(outcome.cleanup).toBe("left");
    expect(fake.list().length).toBeGreaterThan(0);
    expect(fake.list().every((path) => path.startsWith("/" + KEY))).toBe(true);
  });

  it("a server without an ETag: no atomic create, no replace and no conditional delete, whatever it says about conditions", async () => {
    const { outcome } = await run({ etag: "none" });
    expect(outcome.observed).toMatchObject({ etag: null, atomicCreate: false, atomicReplace: false, atomicDelete: false });
    expect(stepsOf(outcome).etag).toBe(false);
  });

  it("a server that overwrites on MOVE Overwrite: F has no atomic create: nothing may be written there", async () => {
    const { outcome } = await run({ ignoreOverwrite: true });
    expect(outcome.observed).toMatchObject({ atomicCreate: false });
    expect(stepsOf(outcome).move_create).toBe(false);
  });

  it("Apache's ETag is weak for a file changed a moment ago: the probe reads it again until it is strong and then confirms create, replace and delete", async () => {
    const started = Date.now();
    const { outcome } = await run({ weakEtag: 1500 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
    expect(stepsOf(outcome)).toMatchObject({ put_conditional: true, move_source_conditional: true, move_conditional: true, delete_conditional: true });
    expect(outcome.observed).toMatchObject({ atomicCreate: true, atomicReplace: true, atomicDelete: true });
    expect(outcome.cleanup).toBe("removed");
  }, 60_000);

  it("an ETag that stays weak proves nothing: no atomic create, no replace, no conditional delete, after a bounded number of reads; the files stay", async () => {
    const { fake, outcome } = await run({ weakEtag: true });
    expect(outcome.observed).toMatchObject({ atomicCreate: false, atomicReplace: false, atomicDelete: false });
    expect(stepsOf(outcome)).toMatchObject({ move_create: true, put_create: true, put_conditional: false, move_conditional: false, delete_conditional: false });
    // Bounded: a few looks per wait, not an endless loop.
    expect(fake.log.filter((entry) => entry.method === "PROPFIND").length).toBeLessThan(120);
    expect(outcome.cleanup).toBe("left");
  }, 120_000);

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

  it("on a server that ignores If-None-Match a file that takes the probe's name in the same instant is not taken for the probe's own", async () => {
    const fake = await startFakeDav({ ifNoneMatch: "ignore" });
    servers.push(fake);
    const base = await davProfile(fake.port);
    const profile = { ...base, tlsPin: { sha256: fake.pin, certPem: fake.certPem } } as ConnectionProfile;
    let armed = true;
    const checker = createWebdavChecker({ hooks: { beforeRequest: ({ method }) => { if (armed && method === "PUT") { armed = false; fake.write("/" + KEY, "FOREIGN-BYTES"); } } } });
    // The PUT replaces the foreign file (the server ignored If-None-Match): 204, not 201 — the probe refuses to go on and deletes nothing.
    await expect(checker.probe({ profile, secret: { password: fake.password }, probeKey: KEY, signal: signal() })).rejects.toMatchObject({ code: "already_exists" });
    expect(fake.log.filter((entry) => entry.method === "DELETE")).toHaveLength(0);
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
