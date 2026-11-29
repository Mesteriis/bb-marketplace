// S31 (task 13): 1 GiB both ways on vsftpd (explicit TLS, pinned leaf). Runs only with COMMANDER_STAND=ftp COMMANDER_STAND_HEAVY=1
// (tests/stands/README.md); the leftovers are read from inside the container.
import { afterAll, beforeAll, it } from "vitest";
import { parsePosix } from "../../../src/core/path.ts";
import { createFtpProvider } from "../../../src/adapters/bb/ftp-provider.ts";
import { FTP_ENDPOINT, WINDOW } from "../../../src/adapters/bb/testing/ftp-kit.ts";
import { describeHeavy, roundTripGiB } from "../heavy.ts";
import { upStand, type Stand } from "./stand.ts";

let stand: Stand;

describeHeavy("FTPS, 1 GiB both ways", () => {
  beforeAll(async () => { stand = await upStand(); }, 300_000);
  afterAll(async () => { await stand?.down(); }, 120_000);
  it("vsftpd explicit TLS: SHA-256 equals the literal, nothing but the file in the data directory", async () => {
    const server = stand.servers.explicit;
    const provider = createFtpProvider({
      endpoint: FTP_ENDPOINT,
      config: { host: "127.0.0.1", port: server.port, root: "/data", username: stand.username, tls: "explicit", tlsPin: { sha256: server.pin!, certPem: server.certPem! }, plaintextConsent: false },
      secret: async () => ({ password: stand.password }), access: () => WINDOW,
    });
    try {
      const dir = parsePosix("/heavy");
      await provider.mkdir(dir, new AbortController().signal);
      await roundTripGiB({
        label: "FTPS vsftpd explicit", remote: provider, remoteEndpoint: FTP_ENDPOINT, remoteDir: dir,
        leftovers: async () => stand.files("explicit").filter((path) => path !== "./heavy" && path !== "./heavy/gib.bin").map((path) => `file:${path}`),
      });
    } finally { provider.close(); }
  }, 1_800_000);
});
