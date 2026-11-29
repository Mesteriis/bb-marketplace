// The shared provider suite (S25) on the FTP provider over the in-memory FTPS server. The same suite runs on vsftpd in
// tests/stands/ftp; this run needs no Docker. The full 1005-entry paging case runs in the heavy project
// (provider-listing-full.test.ts), so this file keeps the default limit.
import { afterEach } from "vitest";
import { closeConformanceServers, makeFtpConformance } from "./testing/conformance-makes.ts";
import { runProviderConformance } from "./testing/provider-conformance.ts";

afterEach(closeConformanceServers);

runProviderConformance("FtpProvider (in-memory FTPS server)", makeFtpConformance, {
  caps: ["list", "stat", "read", "write", "mkdir", "rename", "remove", "seek"],
  caseSensitive: true, tls: true, tlsKind: "ftps", preservesMtime: true,
});
