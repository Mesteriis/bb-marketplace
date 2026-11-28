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

export interface FakeTlsOptions {
  /** ftps: which certificate the DATA channel presents. "other" is the leaf a verifying client must reject (task 12). */
  dataCertificate?: "same" | "other";
}

export async function startFakeTlsServer(kind: "https" | "ftps", options: FakeTlsOptions = {}): Promise<FakeTlsServer> {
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
  const dataServers: net.Server[] = [];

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

  // FTPS, explicit. Anything a client sends before AUTH TLS travels in clear text: USER and PASS there count as
  // credentials. After TLS the control channel answers USER, PASS, PBSZ, PROT and PASV; a PASV opens a TLS data channel
  // (this identity, or the other one) whose received bytes count as file content.
  function openDataChannel(secureControl: tls.TLSSocket): Promise<number> {
    const identityForData = options.dataCertificate === "other" ? other : identity;
    return new Promise((resolve) => {
      const data = tls.createServer({ key: identityForData.key, cert: identityForData.cert }, (socket) => {
        sockets.add(socket);
        socket.on("data", (chunk) => { content += chunk.length; });
        socket.on("end", () => { socket.end(); secureControl.write("226 transfer complete\r\n"); });
        socket.on("error", () => undefined);
      });
      data.on("tlsClientError", () => undefined);
      data.listen(0, "127.0.0.1", () => {
        dataServers.push(data);
        resolve((data.address() as net.AddressInfo).port);
      });
    });
  }

  function serveFtps(plain: net.Socket): void {
    plain.write("220 fixture ready\r\n");
    const onPlain = (chunk: Buffer) => {
      for (const line of chunk.toString("latin1").split("\r\n").filter(Boolean)) {
        if (/^AUTH TLS/i.test(line)) {
          plain.write("234 AUTH TLS ok\r\n");
          plain.off("data", onPlain);
          const secure = new tls.TLSSocket(plain, { isServer: true, key: identity.key, cert: identity.cert });
          secure.on("error", () => undefined);
          secure.on("data", async (data) => {
            for (const command of data.toString("latin1").split("\r\n").filter(Boolean)) {
              if (/^(USER|PASS) /i.test(command)) { credentials++; secure.write(/^USER/i.test(command) ? "331 need password\r\n" : "230 logged in\r\n"); }
              else if (/^(PBSZ|PROT)/i.test(command)) secure.write("200 ok\r\n");
              else if (/^(PASV|EPSV)/i.test(command)) {
                const port = await openDataChannel(secure);
                secure.write(/^EPSV/i.test(command) ? `229 Entering Extended Passive Mode (|||${port}|)\r\n`
                  : `227 Entering Passive Mode (127,0,0,1,${port >> 8},${port & 255})\r\n`);
              } else if (/^(STOR|RETR|LIST)/i.test(command)) secure.write("150 opening data connection\r\n");
              else secure.write("502 not implemented\r\n");
            }
          });
          return;
        }
        if (/^(USER|PASS) /i.test(line)) credentials++;
        plain.write("530 use AUTH TLS first\r\n");
      }
    };
    plain.on("data", onPlain);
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
      for (const data of dataServers) data.close();
      server.close(() => resolve());
    }),
  };
}
