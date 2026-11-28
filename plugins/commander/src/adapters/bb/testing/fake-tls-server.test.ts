import net from "node:net";
import https from "node:https";
import tls from "node:tls";
import { afterEach, describe, expect, it } from "vitest";
import { startFakeTlsServer, type FakeTlsServer } from "./fake-tls-server.ts";

let server: FakeTlsServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

// Reference connectors in the manner of ADR 0003 §6: they decide on the exact SHA-256 of the leaf before the
// application sends a single byte. The real providers (tasks 9, 10, 12) are tested through the same server.
function httpsPinned(target: FakeTlsServer, pin: string, body: string): Promise<number> {
  const agent = new https.Agent();
  (agent as unknown as { createConnection: (o: tls.ConnectionOptions, cb: (e: Error | null, s?: tls.TLSSocket) => void) => void })
    .createConnection = (options, callback) => {
    const socket = tls.connect({ ...options, host: "127.0.0.1", rejectUnauthorized: false });
    socket.once("error", callback);
    socket.once("secureConnect", () => {
      if (socket.getPeerCertificate().fingerprint256.replaceAll(":", "").toLowerCase() !== pin) {
        socket.destroy();
        callback(new Error("tls_rejected"));
      } else callback(null, socket);
    });
  };
  return new Promise((resolve, reject) => {
    const request = https.request({
      host: "127.0.0.1", port: target.port, method: "PUT", path: "/obj", agent,
      headers: { Authorization: "AWS4-HMAC-SHA256 Credential=fixture", "Content-Length": String(Buffer.byteLength(body)) },
    }, (response) => { response.resume(); response.on("end", () => resolve(response.statusCode ?? 0)); });
    request.on("error", reject);
    request.end(body);
  });
}

describe("fake TLS server for S3 and WebDAV (HTTPS)", () => {
  it("counts credentials and content bytes separately when the pinned fingerprint is right", async () => {
    server = await startFakeTlsServer("https");
    expect(await httpsPinned(server, server.pin, "hello")).toBe(200);
    expect(server.credentials()).toBe(1);
    expect(server.contentBytes()).toBe(5);
  });
  it("a wrong pin: both counters stay 0", async () => {
    server = await startFakeTlsServer("https");
    await expect(httpsPinned(server, server.otherPin, "hello")).rejects.toThrow("tls_rejected");
    expect(server.credentials()).toBe(0);
    expect(server.contentBytes()).toBe(0);
  });
  it("the two certificates have different fingerprints, 64 lowercase hex digits", async () => {
    server = await startFakeTlsServer("https");
    expect(server.pin).toMatch(/^[0-9a-f]{64}$/);
    expect(server.otherPin).toMatch(/^[0-9a-f]{64}$/);
    expect(server.pin).not.toBe(server.otherPin);
  });
});

function ftpsPinned(target: FakeTlsServer, pin: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const plain = net.connect(target.port, "127.0.0.1");
    let stage = 0;
    plain.on("error", reject);
    plain.on("data", (chunk) => {
      const text = chunk.toString();
      if (stage === 0 && text.startsWith("220")) { stage = 1; plain.write("AUTH TLS\r\n"); return; }
      if (stage === 1 && text.startsWith("234")) {
        stage = 2;
        plain.removeAllListeners("data");
        const secure = tls.connect({ socket: plain, host: "127.0.0.1", rejectUnauthorized: false });
        secure.on("error", reject);
        secure.once("secureConnect", () => {
          if (secure.getPeerCertificate().fingerprint256.replaceAll(":", "").toLowerCase() !== pin) {
            secure.destroy();
            reject(new Error("tls_rejected"));
            return;
          }
          secure.write("USER fixture\r\nPASS s3cr3t-fixture\r\n");
          secure.once("data", () => { secure.end(); resolve("sent"); });
        });
      }
    });
  });
}

describe("fake TLS server for FTPS (explicit, control channel)", () => {
  it("counts USER and PASS as credentials when the pin is right", async () => {
    server = await startFakeTlsServer("ftps");
    expect(await ftpsPinned(server, server.pin)).toBe("sent");
    expect(server.credentials()).toBe(2);
    expect(server.contentBytes()).toBe(0);
  });
  it("a wrong pin: no USER or PASS reach the server", async () => {
    server = await startFakeTlsServer("ftps");
    await expect(ftpsPinned(server, server.otherPin)).rejects.toThrow("tls_rejected");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(server.credentials()).toBe(0);
    expect(server.contentBytes()).toBe(0);
  });
});

// --- FTPS: clear-text commands before AUTH TLS, and the data channel (for task 12) ---

function ftpsSession(target: FakeTlsServer, pin: string, steps: string[]): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const replies: string[] = [];
    const plain = net.connect(target.port, "127.0.0.1");
    plain.on("error", reject);
    plain.once("data", () => {
      plain.write("AUTH TLS\r\n");
      plain.once("data", () => {
        const secure = tls.connect({ socket: plain, host: "127.0.0.1", rejectUnauthorized: false });
        secure.on("error", reject);
        secure.once("secureConnect", () => {
          if (secure.getPeerCertificate().fingerprint256.replaceAll(":", "").toLowerCase() !== pin) { secure.destroy(); reject(new Error("tls_rejected")); return; }
          let index = 0;
          const next = () => { if (index < steps.length) secure.write(steps[index++] + "\r\n"); else { secure.end(); resolve(replies); } };
          secure.on("data", (chunk) => { replies.push(chunk.toString().trim()); next(); });
          next();
        });
      });
    });
  });
}

function ftpsData(target: FakeTlsServer, controlPin: string, payload: string): Promise<void> {
  return new Promise((resolve, reject) => {
    ftpsSession(target, controlPin, ["PBSZ 0", "PROT P", "PASV"]).then((replies) => {
      const match = /\(127,0,0,1,(\d+),(\d+)\)/.exec(replies.at(-1) ?? "");
      if (!match) { reject(new Error("no PASV reply")); return; }
      const port = Number(match[1]) * 256 + Number(match[2]);
      const data = tls.connect({ host: "127.0.0.1", port, rejectUnauthorized: false });
      data.on("error", reject);
      data.once("secureConnect", () => {
        if (data.getPeerCertificate().fingerprint256.replaceAll(":", "").toLowerCase() !== controlPin) { data.destroy(); reject(new Error("tls_rejected")); return; }
        data.end(payload, () => setTimeout(resolve, 30));
      });
    }, reject);
  });
}

describe("fake FTPS server: pre-TLS credentials and the data channel", () => {
  it("USER and PASS sent in clear text before AUTH TLS are counted as credentials", async () => {
    server = await startFakeTlsServer("ftps");
    await new Promise<void>((resolve, reject) => {
      const plain = net.connect(server!.port, "127.0.0.1");
      plain.on("error", reject);
      plain.once("data", () => { plain.write("USER fixture\r\nPASS s3cr3t-fixture\r\n"); setTimeout(() => { plain.destroy(); resolve(); }, 50); });
    });
    expect(server.credentials()).toBe(2);
    expect(server.contentBytes()).toBe(0);
  });
  it("a data channel with the control certificate carries file bytes that are counted as content", async () => {
    server = await startFakeTlsServer("ftps");
    await ftpsData(server, server.pin, "hello");
    expect(server.contentBytes()).toBe(5);
    expect(server.credentials()).toBe(0);
  });
  it("a data channel with another leaf is rejected by a client that checks it: 0 content bytes", async () => {
    server = await startFakeTlsServer("ftps", { dataCertificate: "other" });
    await expect(ftpsData(server, server.pin, "hello")).rejects.toThrow("tls_rejected");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(server.contentBytes()).toBe(0);
  });
});
