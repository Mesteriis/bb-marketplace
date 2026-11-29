import net from "node:net";
import { describe, expect, it } from "vitest";
import { describeCertificate, fetchCertificate } from "./pinned-tls.ts";
import { startFakeTlsServer } from "./testing/fake-tls-server.ts";
import { startFakeS3 } from "./testing/fake-s3-server.ts";
import { X509Certificate } from "node:crypto";

describe("fetchCertificate: what the owner is shown before pinning", () => {
  it("returns the server's leaf (SHA-256, subject, expiry, self-signed, PEM) and sends no application data or credentials", async () => {
    const server = await startFakeTlsServer("https");
    try {
      const candidate = await fetchCertificate("127.0.0.1", server.port, new AbortController().signal);
      expect(candidate.sha256).toBe(server.pin);
      expect(candidate.selfSigned).toBe(true);
      expect(candidate.subject).toContain("server.fixture.invalid");
      expect(candidate.certPem).toBe(server.certPem.replace(/\r/g, ""));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect([server.credentials(), server.contentBytes()]).toEqual([0, 0]);
    } finally {
      await server.close();
    }
  });

  it("does not trust what it reads: an untrusted self-signed certificate is returned, not refused", async () => {
    const fake = await startFakeS3();
    try {
      expect((await fetchCertificate("127.0.0.1", fake.port, new AbortController().signal)).sha256).toBe(fake.pin);
      expect(fake.requests).toHaveLength(0);
    } finally {
      await fake.close();
    }
  });

  it("a cancelled call is cancelled, with no connection made", async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(fetchCertificate("127.0.0.1", 9, stop.signal)).rejects.toMatchObject({ code: "cancelled" });
  });

  it("a port nobody listens on is a retryable connection_failed, not a TLS rejection", async () => {
    const free = await new Promise<number>((resolve) => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); }); });
    await expect(fetchCertificate("127.0.0.1", free, new AbortController().signal)).rejects.toMatchObject({ code: "connection_failed", retryable: true });
  });

  it("a server that is not TLS at all is connection_failed too", async () => {
    const plain = net.createServer((socket) => socket.end("220 hello\r\n"));
    await new Promise<void>((resolve) => plain.listen(0, "127.0.0.1", resolve));
    try {
      await expect(fetchCertificate("127.0.0.1", (plain.address() as net.AddressInfo).port, new AbortController().signal)).rejects.toMatchObject({ code: "connection_failed" });
    } finally {
      plain.close();
    }
  });
});

describe("describeCertificate", () => {
  it("describes a DER certificate and tells a self-signed one from none", async () => {
    const server = await startFakeTlsServer("https");
    try {
      const der = new X509Certificate(server.certPem).raw;
      expect(describeCertificate(der)).toMatchObject({ sha256: server.pin, selfSigned: true });
    } finally {
      await server.close();
    }
  });
});
