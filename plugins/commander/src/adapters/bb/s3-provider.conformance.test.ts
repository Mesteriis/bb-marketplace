// The shared provider suite (S25) on the S3 provider over an in-memory S3 server. The same suite runs on the real MinIO
// and Garage stands (tests/stands/s3); this run needs no Docker. The full 1005-entry paging case runs in the heavy
// project (provider-listing-full.test.ts).
import { afterEach } from "vitest";
import { closeConformanceServers, makeS3Conformance } from "./testing/conformance-makes.ts";
import { runProviderConformance } from "./testing/provider-conformance.ts";

afterEach(closeConformanceServers);

runProviderConformance("S3Provider (in-memory S3 server)", makeS3Conformance, {
  caps: ["list", "stat", "read", "write", "mkdir", "remove", "atomicReplace", "seek"],
  caseSensitive: true, tls: true, preservesMtime: true,
});
