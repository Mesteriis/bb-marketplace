// Providers for the shared conformance suite (S25), shared by the ordinary suite files and the heavy full-listing file
// (provider-listing-full.test.ts), so both run the same provider over the same transport.
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Endpoint } from "../../../core/model.ts";
import { parsePosix } from "../../../core/path.ts";
import { HostFsContract } from "../../../core/wire/host-fs.ts";
import { fixturePath } from "../../../../tests/host-fs/fixtures.ts";
import type { FtpHooks } from "../ftp-session.ts";
import { createHostFs } from "../host-fs/index.ts";
import { createLocalProvider } from "../local-provider.ts";
import type { TransportHooks } from "../s3-client.ts";
import { startFakeFtpServer, type FakeFtpServer } from "./fake-ftp-server.ts";
import { startFakeS3, type FakeS3 } from "./fake-s3-server.ts";
import { makeFtpProvider } from "./ftp-kit.ts";
import type { ConformanceEnv, MakeProvider } from "./provider-conformance.ts";
import { ATOMIC, makeS3Provider } from "./s3-kit.ts";

const localEndpoint: Endpoint = {
  id: "host:test", provider: "local", label: "Test host", machine: "Test", hostId: "test", readOnly: false, caseSensitive: true,
};

function heldGate() {
  let held: Promise<void> | null = null;
  return {
    /** Awaited by the transport before each request: waits while a case holds the gate. */
    pass: async () => { const waiting = held; held = null; await waiting; },
    gate: { hold: () => { let release!: () => void; held = new Promise<void>((resolve) => { release = resolve; }); return release; } },
  };
}

/** LocalProvider on real files of a temporary directory, through the host harness (one RPC per call). */
export const makeLocalConformance: MakeProvider = async () => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), "commander-conformance-"));
  const host = createHostFs();
  const harness = experimental_createHostEntryHarness(experimental_defineHostEntry({
    contract: HostFsContract, handlers: host.rpcHandlers, dispose: host.dispose,
  }));
  let requests = 0;
  const { pass, gate } = heldGate();
  const provider = createLocalProvider(localEndpoint, {
    call: async (method, input, options) => {
      requests++;
      await pass();
      return harness.experimental_call(method, input, { signal: options.signal });
    },
  });
  return {
    provider, root: fixturePath(directory), requests: () => requests, gate,
    close: async () => { await rm(directory, { recursive: true, force: true }); },
  };
};

const servers: { close(): Promise<void> }[] = [];
/** Stops the in-memory servers the S3 and FTP makers started; a file that uses them calls it after each test. */
export async function closeConformanceServers(): Promise<void> {
  await Promise.all(servers.splice(0).map((server) => server.close()));
}

let counter = 0;

/** S3Provider over the in-memory S3 server; with `tls`, a provider that talks to the fake TLS server. */
export const makeS3Conformance: MakeProvider = async (tls) => {
  const { pass, gate } = heldGate();
  const hooks: TransportHooks = { beforeRequest: pass };
  const root = parsePosix(`/conformance-${++counter}`);
  if (tls) {
    const provider = makeS3Provider({ port: tls.server.port, bucket: "bucket", certPem: tls.server.certPem, pin: tls.server.pin }, { access: ATOMIC, pin: tls.wrongPin, hooks });
    return { provider, root, requests: () => provider.requests(), gate, close: async () => provider.close() } satisfies ConformanceEnv;
  }
  const server: FakeS3 = await startFakeS3();
  servers.push(server);
  const provider = makeS3Provider(server, { access: ATOMIC, hooks });
  await provider.mkdir(root, new AbortController().signal);
  return { provider, root, requests: () => provider.requests(), gate, close: async () => provider.close() } satisfies ConformanceEnv;
};

/** FtpProvider over the in-memory FTPS server; with `tls`, a provider that talks to the fake TLS server. */
export const makeFtpConformance: MakeProvider = async (tls) => {
  const { pass, gate } = heldGate();
  const hooks: FtpHooks = { beforeRequest: pass };
  if (tls) {
    const provider = makeFtpProvider({ port: tls.server.port, certPem: tls.server.certPem, pin: tls.wrongPin }, { hooks });
    return { provider, root: parsePosix("/tls"), requests: () => provider.requests(), gate, close: async () => provider.close() } satisfies ConformanceEnv;
  }
  const server: FakeFtpServer = await startFakeFtpServer();
  servers.push(server);
  const provider = makeFtpProvider(server, { hooks });
  const root = parsePosix(`/conformance-${++counter}`);
  await provider.mkdir(root, new AbortController().signal);
  return { provider, root, requests: () => provider.requests(), gate, close: async () => provider.close() } satisfies ConformanceEnv;
};
