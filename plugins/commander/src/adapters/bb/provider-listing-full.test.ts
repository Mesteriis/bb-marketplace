// The full paging case of the shared suite: 1005 directories made one by one, then pages of at most LIST_PAGE_MAX.
// CPU alone (measured 2026-11-29, load ≈ 12): S3 in-memory 1.4 s, LocalProvider through the host harness 0.6 s,
// FTP in-memory 0.14 s. The ordinary suite files page with a small limit instead; SFTP (mock) and FakeProvider run this
// case in their own suite (about 20 ms each).
// Under 24 busy loops on 18 cores (load 29–55) the S3 case took over 30 s in 3 of 3 runs (about ×21 its cost alone), so
// this file alone gets 120 s a test: ×85 over 1.4 s. The work is the 1005 requests themselves, not a wait.
import { afterEach, vi } from "vitest";
import { closeConformanceServers, makeFtpConformance, makeLocalConformance, makeS3Conformance } from "./testing/conformance-makes.ts";
import { runFullListing } from "./testing/provider-conformance.ts";

vi.setConfig({ testTimeout: 120_000 });
afterEach(closeConformanceServers);

runFullListing("LocalProvider (real files through the host harness)", makeLocalConformance);
runFullListing("S3Provider (in-memory S3 server)", makeS3Conformance);
runFullListing("FtpProvider (in-memory FTPS server)", makeFtpConformance);
