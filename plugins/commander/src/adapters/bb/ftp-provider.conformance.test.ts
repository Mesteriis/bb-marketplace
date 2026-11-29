// The shared provider suite (S25) on the FTP provider over the in-memory FTPS server. The same suite runs on vsftpd in
// tests/stands/ftp; this run needs no Docker. The suite lists 1005 directories, one request each: a longer limit than 5 s.
import { afterEach, vi } from "vitest";
import { parsePosix } from "../../core/path.ts";
import { runProviderConformance, type ConformanceEnv, type MakeProvider } from "./testing/provider-conformance.ts";
import { startFakeFtpServer, type FakeFtpServer } from "./testing/fake-ftp-server.ts";
import { makeFtpProvider } from "./testing/ftp-kit.ts";
import type { FtpHooks } from "./ftp-session.ts";

vi.setConfig({ testTimeout: 60_000 });

const servers: FakeFtpServer[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });

let counter = 0;
const make: MakeProvider = async (tls) => {
  let held: Promise<void> | null = null;
  const hooks: FtpHooks = { beforeRequest: async () => { const waiting = held; held = null; await waiting; } };
  const gate = { hold: () => { let release!: () => void; held = new Promise<void>((resolve) => { release = resolve; }); return release; } };
  if (tls) {
    const provider = makeFtpProvider({ port: tls.server.port, certPem: tls.server.certPem, pin: tls.wrongPin }, { hooks });
    return { provider, root: parsePosix("/tls"), requests: () => provider.requests(), gate, close: async () => provider.close() } satisfies ConformanceEnv;
  }
  const server = await startFakeFtpServer();
  servers.push(server);
  const provider = makeFtpProvider(server, { hooks });
  const root = parsePosix(`/conformance-${++counter}`);
  await provider.mkdir(root, new AbortController().signal);
  return { provider, root, requests: () => provider.requests(), gate, close: async () => provider.close() } satisfies ConformanceEnv;
};

runProviderConformance("FtpProvider (in-memory FTPS server)", make, {
  caps: ["list", "stat", "read", "write", "mkdir", "rename", "remove", "seek"],
  caseSensitive: true, tls: true, tlsKind: "ftps", preservesMtime: true,
});
