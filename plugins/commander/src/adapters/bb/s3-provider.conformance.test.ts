// The shared provider suite (S25) on the S3 provider over an in-memory S3 server. The same suite runs on the real MinIO
// and Garage stands (tests/stands/s3); this run needs no Docker.
import { afterEach } from "vitest";
import { parsePosix } from "../../core/path.ts";
import { runProviderConformance, type ConformanceEnv, type MakeProvider } from "./testing/provider-conformance.ts";
import { startFakeS3, type FakeS3 } from "./testing/fake-s3-server.ts";
import { ATOMIC, makeS3Provider } from "./testing/s3-kit.ts";
import type { TransportHooks } from "./s3-client.ts";

const servers: FakeS3[] = [];
afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });

let counter = 0;
const make: MakeProvider = async (tls) => {
  let held: Promise<void> | null = null;
  const hooks: TransportHooks = { beforeRequest: async () => { const waiting = held; held = null; await waiting; } };
  const root = parsePosix(`/conformance-${++counter}`);
  const gate = { hold: () => { let release!: () => void; held = new Promise<void>((resolve) => { release = resolve; }); return release; } };
  if (tls) {
    const provider = makeS3Provider({ port: tls.server.port, bucket: "bucket", certPem: tls.server.certPem, pin: tls.server.pin }, { access: ATOMIC, pin: tls.wrongPin, hooks });
    return { provider, root, requests: () => provider.requests(), gate, close: async () => provider.close() } satisfies ConformanceEnv;
  }
  const server = await startFakeS3();
  servers.push(server);
  const provider = makeS3Provider(server, { access: ATOMIC, hooks });
  await provider.mkdir(root, new AbortController().signal);
  return { provider, root, requests: () => provider.requests(), gate, close: async () => provider.close() } satisfies ConformanceEnv;
};

runProviderConformance("S3Provider (in-memory S3 server)", make, {
  caps: ["list", "stat", "read", "write", "mkdir", "remove", "atomicReplace", "seek"],
  caseSensitive: true, tls: true, preservesMtime: true,
});
