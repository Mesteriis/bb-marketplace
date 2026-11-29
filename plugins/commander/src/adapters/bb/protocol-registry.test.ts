import { describe, expect, it } from "vitest";
import { s3Matrix } from "../../core/capability-matrix.ts";
import { ConnectionProfile } from "../../core/connection-profile.ts";
import { createEndpoints } from "./endpoints.ts";
import { createProtocolRegistry, type ProtocolEntry } from "./protocol-registry.ts";
import { s3Protocol } from "./s3-endpoint.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { ProviderKind } from "../../core/model.ts";

const UUID = "5b568675-f842-4a96-83e0-78ae53d96024";
const signal = () => new AbortController().signal;
const ftp = ConnectionProfile.parse({
  protocol: "ftp", id: UUID, name: "media", host: "ftp.example.test", port: 21, username: "u", root: "/", tls: "explicit", tlsPin: null,
  plaintextConsent: false, checkWindowConsent: false, secretRef: null, target: "a".repeat(64), createdAt: "2026-11-28T00:00:00.000Z", probe: null,
});
const view = { id: `ftp:${UUID}`, provider: "ftp" as const, hostId: null, label: "media", machine: "ftp.example.test:21", readOnly: true, caseSensitive: true };

/** A protocol whose check writes nothing (the FTP shape): the entry the registry must allow. */
function readOnlyProtocol(log: string[]): ProtocolEntry {
  return {
    kind: "ftp",
    checker: {
      async probe() {
        log.push("probe");
        return { tls: null, steps: [{ id: "connect", ok: true }, { id: "list_root", ok: true }], cleanup: "none",
          observed: { server: "vsftpd", etag: null, atomicCreate: false, atomicReplace: false, versioning: null, keepsTime: false } };
      },
    },
    createProvider({ id }) {
      log.push("create " + id);
      const fake = new FakeProvider(id, true);
      return Object.assign(fake, { close: () => { log.push("close " + id); } });
    },
    capabilities: () => ({ rows: [], time: [] }),
    home: () => ({ segments: [{ t: "media" }] }),
  };
}

function endpointsWith(registry: ReturnType<typeof createProtocolRegistry>, reads: string[]) {
  const bb = {
    hosts: { experimental_client: () => ({ call: async () => { throw new Error("no host"); } }) },
    sdk: { hosts: { list: async () => [] }, plugins: { callRpc: async (call: { outputSchema: { parse(value: unknown): unknown } }) => call.outputSchema.parse({ profiles: [] }) } },
  };
  return createEndpoints(bb as never, () => null, {
    views: () => [view], has: (id) => id === view.id, registry,
    profile: () => ftp, secret: async () => { reads.push("secret"); return { password: "x" }; },
  });
}

describe("protocol registry", () => {
  it("a protocol that is not registered: the checker does not support it, a probe is unsupported, nothing is connected and no secret is read", async () => {
    const registry = createProtocolRegistry([s3Protocol]);
    expect(registry.checker.supports("ftp")).toBe(false);
    expect(registry.checker.supports("s3")).toBe(true);
    await expect(registry.checker.probe({ profile: ftp, secret: null, probeKey: ".commander-probe-7f1c2b34-0a5d-4e6f-9b8c-1d2e3f4a5b6c", signal: signal() }))
      .rejects.toMatchObject({ code: "unsupported" });
    const reads: string[] = [];
    const endpoints = endpointsWith(registry, reads);
    await expect(endpoints.prepare([view.id], signal())).rejects.toMatchObject({ code: "unsupported" });
    expect(() => endpoints.provider(view.id)).toThrowError(expect.objectContaining({ code: "unsupported" }));
    expect(reads).toEqual([]);
  });

  it("with no registry at all every network protocol is unsupported", async () => {
    const endpoints = endpointsWith(createProtocolRegistry(), []);
    await expect(endpoints.prepare([view.id], signal())).rejects.toMatchObject({ code: "unsupported" });
  });

  it("a registered protocol is built through its entry, opens in its home, is dropped by forget and closed with the endpoints", async () => {
    const log: string[] = [];
    const reads: string[] = [];
    const endpoints = endpointsWith(createProtocolRegistry([readOnlyProtocol(log)]), reads);
    await endpoints.prepare([view.id], signal());
    expect(endpoints.provider(view.id).endpoint.id).toBe(view.id);
    expect(endpoints.home(view.id)).toEqual({ segments: [{ t: "media" }] });
    expect(endpoints.protectedPathsFor(view.id)).toEqual([]);
    await endpoints.prepare([view.id], signal());
    expect(log).toEqual([`create ${view.id}`]);
    endpoints.forget(view.id);
    expect(log).toEqual([`create ${view.id}`, `close ${view.id}`]);
    await endpoints.prepare([view.id], signal());
    await endpoints.close();
    expect(log).toEqual([`create ${view.id}`, `close ${view.id}`, `create ${view.id}`, `close ${view.id}`]);
    expect(reads).toEqual([]);
  });

  it("an entry whose check writes nothing is allowed: its outcome is routed unchanged, with no atomic create", async () => {
    const log: string[] = [];
    const registry = createProtocolRegistry([readOnlyProtocol(log)]);
    expect(registry.checker.supports("ftp")).toBe(true);
    const outcome = await registry.checker.probe({ profile: ftp, secret: { password: "x" }, probeKey: ".commander-probe-7f1c2b34-0a5d-4e6f-9b8c-1d2e3f4a5b6c", signal: signal() });
    expect(outcome.cleanup).toBe("none");
    expect(outcome.observed).toMatchObject({ atomicCreate: false, atomicReplace: false });
    expect(log).toEqual(["probe"]);
  });

  it("a protocol cannot be registered twice", () => {
    expect(() => createProtocolRegistry([s3Protocol, s3Protocol])).toThrowError(expect.objectContaining({ code: "internal" }));
  });

  it("the entry carries its own matrix builder: S3's is the core's s3Matrix", () => {
    expect(s3Protocol.capabilities).toBe(s3Matrix);
    expect(createProtocolRegistry([s3Protocol]).get("s3")?.capabilities).toBe(s3Matrix);
    expect(createProtocolRegistry([s3Protocol]).get("ftp")).toBeUndefined();
  });

  it("the checker of the registry says whether a check writes a trial object, per protocol", () => {
    const registry = createProtocolRegistry([s3Protocol, { ...readOnlyProtocol([]), writesTrial: false }]);
    expect(registry.checker.writesTrial?.("s3")).toBe(true);
    expect(registry.checker.writesTrial?.("ftp")).toBe(false);
  });

  it("every network protocol is a provider kind", () => {
    for (const kind of ["s3", "webdav", "smb", "ftp"]) expect(ProviderKind.options).toContain(kind);
  });
});

it("the multiplexed checker forwards the extra probe names of a protocol and answers none for the others", () => {
  const registry = createProtocolRegistry([
    { kind: "smb", checker: { probe: async () => { throw new Error("n/a"); }, probeNames: (_protocol: string, key: string) => [key + ".part"] }, createProvider: () => { throw new Error("n/a"); }, capabilities: (() => { throw new Error("n/a"); }) as never },
  ] as never);
  expect(registry.checker.probeNames?.("smb", ".commander-probe-x")).toEqual([".commander-probe-x.part"]);
  expect(registry.checker.probeNames?.("s3", ".commander-probe-x")).toEqual([]);
});
