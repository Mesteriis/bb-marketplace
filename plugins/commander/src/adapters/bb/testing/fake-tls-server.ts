import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { X509Certificate } from "node:crypto";

/**
 * A stand-in server for the TLS pin checks of the network providers (S25, ADR 0003 §6). It serves a self-signed
 * certificate on 127.0.0.1 and counts, separately, what a client sent that it must never send to a server it has
 * not verified: credentials (an Authorization header, a SigV4 signature, FTP USER and PASS) and the bytes of file
 * content. A client that rejects the certificate leaves both counters at 0.
 *
 * "https" speaks just enough HTTP/1.1 to answer 200 (S3, WebDAV). "ftps" speaks explicit FTPS on the control channel:
 * a plain greeting, AUTH TLS, then USER and PASS under TLS (the data channel is task 12's).
 */
export interface FakeTlsServer {
  readonly host: "127.0.0.1";
  readonly port: number;
  /** PEM of the certificate the server presents. */
  readonly certPem: string;
  /** SHA-256 of that certificate (DER), 64 lowercase hex digits: the right pin. */
  readonly pin: string;
  /** SHA-256 of another certificate the server does not present: a wrong pin. */
  readonly otherPin: string;
  credentials(): number;
  contentBytes(): number;
  connections(): number;
  close(): Promise<void>;
}

interface Identity { key: string; cert: string; pin: string }

function makeIdentity(directory: string, name: string): Identity {
  const keyPath = join(directory, `${name}.key`);
  const certPath = join(directory, `${name}.crt`);
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2",
    "-subj", `/CN=${name}.fixture.invalid`, "-addext", "subjectAltName=IP:127.0.0.1",
    "-keyout", keyPath, "-out", certPath,
  ], { stdio: "ignore" });
  const cert = readFileSync(certPath, "utf8");
  return { key: readFileSync(keyPath, "utf8"), cert, pin: fingerprintOf(cert) };
}

export function fingerprintOf(certPem: string): string {
  return new X509Certificate(certPem).fingerprint256.replaceAll(":", "").toLowerCase();
}

const CREDENTIAL_HEADER = /^(authorization|x-amz-security-token):/im;

export async function startFakeTlsServer(kind: "https" | "ftps"): Promise<FakeTlsServer> {
  const directory = mkdtempSync(join(tmpdir(), "commander-fake-tls-"));
  let identity: Identity;
  let other: Identity;
  try {
    identity = makeIdentity(directory, "server");
    other = makeIdentity(directory, "other");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  let credentials = 0;
  let content = 0;
  let connections = 0;
  const sockets = new Set<net.Socket>();

  function serveHttp(socket: tls.TLSSocket): void {
    let buffer = Buffer.alloc(0);
    let headersEnd = -1;
    let length = 0;
    let received = 0;
    socket.on("data", (chunk) => {
      if (headersEnd < 0) {
        buffer = Buffer.concat([buffer, chunk]);
        const end = buffer.indexOf("\r\n\r\n");
        if (end < 0) return;
        const head = buffer.subarray(0, end).toString("latin1");
        if (CREDENTIAL_HEADER.test(head) || /AWS4-HMAC/.test(head)) credentials++;
        length = Number(/^content-length:\s*(\d+)/im.exec(head)?.[1] ?? "0");
        headersEnd = end + 4;
        const body = buffer.length - headersEnd;
        content += body;
        received = body;
      } else {
        content += chunk.length;
        received += chunk.length;
      }
      if (received >= length) {
        socket.write("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        socket.end();
      }
    });
  }

  function serveFtps(plain: net.Socket): void {
    plain.write("220 fixture ready\r\n");
    plain.once("data", () => {
      plain.write("234 AUTH TLS ok\r\n");
      const secure = new tls.TLSSocket(plain, { isServer: true, key: identity.key, cert: identity.cert });
      secure.on("error", () => undefined);
      secure.on("data", (chunk) => {
        const text = chunk.toString("latin1");
        for (const line of text.split("\r\n")) if (/^(USER|PASS) /i.test(line)) credentials++;
        secure.write("230 fixture\r\n");
      });
    });
  }

  const server: net.Server = kind === "https"
    ? tls.createServer({ key: identity.key, cert: identity.cert }, (socket) => { sockets.add(socket); serveHttp(socket); })
    : net.createServer((socket) => { sockets.add(socket); serveFtps(socket); });
  server.on("connection", () => { connections++; });
  server.on("tlsClientError", () => undefined);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;

  return {
    host: "127.0.0.1", port, certPem: identity.cert, pin: identity.pin, otherPin: other.pin,
    credentials: () => credentials, contentBytes: () => content, connections: () => connections,
    close: () => new Promise((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    }),
  };
}
