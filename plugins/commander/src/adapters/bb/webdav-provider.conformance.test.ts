// The shared provider suite (S25) on the WebDAV provider over an in-memory WebDAV server. The same suite runs on the real
// Apache, Go and rclone stands (tests/stands/webdav); this run needs no Docker.
import { afterEach } from "vitest";
import { parsePosix } from "../../core/path.ts";
import { runProviderConformance, type ConformanceEnv, type MakeProvider } from "./testing/provider-conformance.ts";
import { startFakeDav, type FakeDav } from "./testing/fake-webdav-server.ts";
import { ATOMIC, makeDavProvider } from "./testing/webdav-kit.ts";
import type { DavHooks } from "./webdav-client.ts";

const servers: FakeDav[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });

let counter = 0;
const make: MakeProvider = async (tls) => {
  let held: Promise<void> | null = null;
  const hooks: DavHooks = { beforeRequest: async () => { const waiting = held; held = null; await waiting; } };
  const gate = { hold: () => { let release!: () => void; held = new Promise<void>((resolve) => { release = resolve; }); return release; } };
  if (tls) {
    const provider = makeDavProvider({ port: tls.server.port, certPem: tls.server.certPem, pin: tls.server.pin, user: "dav-user", password: "x" }, { access: ATOMIC, pin: tls.wrongPin, hooks });
    return { provider, root: parsePosix("/conformance-0"), requests: () => provider.requests(), gate, close: async () => provider.close() } satisfies ConformanceEnv;
  }
  const server = await startFakeDav({ deadProperties: true, ocMtime: true });
  servers.push(server);
  const provider = makeDavProvider(server, { access: ATOMIC, hooks });
  const root = parsePosix(`/conformance-${++counter}`);
  await provider.mkdir(root, new AbortController().signal);
  return { provider, root, requests: () => provider.requests(), gate, close: async () => provider.close() } satisfies ConformanceEnv;
};

runProviderConformance("WebdavProvider (in-memory WebDAV server)", make, {
  caps: ["list", "stat", "read", "write", "mkdir", "rename", "remove", "atomicReplace", "seek"],
  caseSensitive: true, tls: true, preservesMtime: true, removesDirectories: false,
});
