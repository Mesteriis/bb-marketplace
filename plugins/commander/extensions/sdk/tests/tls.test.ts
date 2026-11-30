import { once } from "node:events";
import { connect } from "node:tls";
import { expect, test } from "vitest";
import { startFakeTlsServer } from "../../../src/adapters/bb/testing/fake-tls-server.ts";

test("reports the leaf SHA-256 and authorization state of a self-signed TLS peer", async () => {
  const sdk = await import("../src/index.ts");
  expect(sdk).toHaveProperty("tlsLeafEvidence");
  const server = await startFakeTlsServer("https");
  const socket = connect({ host: server.host, port: server.port, rejectUnauthorized: false });
  try {
    await once(socket, "secureConnect");
    const evidence = sdk.tlsLeafEvidence(socket);
    expect(evidence.tlsLeafSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(evidence.tlsLeafSha256 === server.pin).toBe(true);
    expect(evidence.tlsAuthorized).toBe(false);
  } finally {
    socket.destroy();
    await server.close();
  }
});
