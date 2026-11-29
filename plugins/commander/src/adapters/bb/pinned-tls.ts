import { createHash, X509Certificate } from "node:crypto";
import type { Duplex } from "node:stream";
import https from "node:https";
import tls from "node:tls";
import { CommanderError } from "../../core/errors.ts";
import type { TlsPin } from "../../core/connection-profile.ts";
import type { TlsCandidate } from "../../core/wire/rpc.ts";

/**
 * An HTTPS agent that hands a socket to the HTTP client only after the server's certificate was checked (ADR 0003 §6).
 * With a pin, the certificate may be self-signed but its leaf must have exactly the pinned SHA-256; without one, the
 * system trust store and the host name decide. The check happens right after the TLS handshake, before the client writes
 * the first byte, so a server that fails it receives no request line, no `Authorization` header and no content.
 * (A check in `secureConnect` of the client's own socket is too late, and `checkServerIdentity` is not called with
 * `rejectUnauthorized: false`: both measured on the stand.)
 */
const noReuse = new WeakSet<object>();
/**
 * The connection that carried an error answer is not used again: MinIO drops it right after a 412 without saying so, and
 * the next request, written to the half-closed socket, would fail with "socket hang up" although the server never saw it.
 */
export function markNoReuse(socket: object | null | undefined): void {
  if (socket) noReuse.add(socket);
}

export function createPinnedAgent(pin: TlsPin | null, extra: { maxSockets?: number } = {}): https.Agent {
  class PinnedAgent extends https.Agent {
    // Node's typings say void, the runtime contract is a boolean: false makes the agent destroy the socket.
    override keepSocketAlive(socket: Duplex): void {
      return (noReuse.has(socket) ? false : (super.keepSocketAlive(socket as never) as unknown)) as never;
    }

    // Node's HTTP agent calls createConnection(options, callback) and accepts the socket through the callback later.
    override createConnection(options: https.RequestOptions, callback?: (error: Error | null, stream: Duplex) => void): Duplex | null | undefined {
      const done = callback ?? (() => {});
      let settled = false;
      const settle = (error: Error | null, socket?: tls.TLSSocket) => {
        if (settled) return;
        settled = true;
        done(error, socket as Duplex);
      };
      const rejected = () => new CommanderError("connection_failed", "The server's TLS certificate was rejected", false, "tls_rejected");
      const socket = tls.connect({
        ...(options as tls.ConnectionOptions),
        rejectUnauthorized: pin === null,
        // An IP address is not a valid SNI name; the pin or the certificate's address decides.
        servername: options.servername && !/^[\d.:]+$/.test(options.servername) ? options.servername : undefined,
      });
      socket.once("secureConnect", () => {
        if (pin !== null) {
          const leaf = socket.getPeerCertificate(true);
          const actual = leaf?.raw ? createHash("sha256").update(leaf.raw).digest("hex") : null;
          if (actual !== pin.sha256) {
            socket.destroy();
            settle(rejected());
            return;
          }
        }
        socket.removeAllListeners("error");
        socket.on("error", () => {});
        settle(null, socket);
      });
      socket.once("error", (error: NodeJS.ErrnoException) => {
        socket.destroy();
        const tlsFailure = typeof error.code === "string" && /^(CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO|ERR_TLS_CERT|ERR_SSL|HOSTNAME_MISMATCH|EPROTO)/.test(error.code);
        settle(tlsFailure ? rejected() : error);
      });
      // The callback form hands the socket over later; nothing is returned.
      return undefined;
    }
  }
  // An idle connection is dropped after 10 s, before a server's own idle limit can close it under a waiting request.
  return new PinnedAgent({ keepAlive: true, maxSockets: extra.maxSockets ?? 8, timeout: 10_000 });
}

/**
 * The certificate a server presents, for the owner to compare and pin (`profile_test`). The handshake only: no byte of
 * application data and no credential is sent, and nothing is trusted (the certificate is read, not verified). The one
 * implementation for every TLS protocol; a protocol that starts TLS inside its own dialogue (explicit FTPS) does its
 * handshake after its own plaintext greeting and uses `describeCertificate` on the peer certificate instead.
 */
export function fetchCertificate(host: string, port: number, signal: AbortSignal): Promise<TlsCandidate> {
  return new Promise<TlsCandidate>((resolve, reject) => {
    // No application data: the handshake only, so nothing but the hello leaves this machine.
    const socket = tls.connect({ host, port, servername: /^[\d.:]+$/.test(host) ? undefined : host, rejectUnauthorized: false });
    const stop = () => { socket.destroy(); reject(new CommanderError("cancelled", "Cancelled")); };
    if (signal.aborted) { stop(); return; }
    signal.addEventListener("abort", stop, { once: true });
    socket.once("error", () => { signal.removeEventListener("abort", stop); reject(new CommanderError("connection_failed", "The connection to the server failed", true)); });
    socket.once("secureConnect", () => {
      signal.removeEventListener("abort", stop);
      const leaf = socket.getPeerCertificate(true);
      socket.destroy();
      try {
        resolve(describeCertificate(leaf.raw));
      } catch {
        reject(new CommanderError("connection_failed", "The server's certificate could not be read", false));
      }
    });
  });
}


/** A peer certificate (DER) as the owner's candidate: fingerprint, subject, expiry, whether it is self-signed. */
export function describeCertificate(der: Buffer): TlsCandidate {
  const certificate = new X509Certificate(der);
  const selfSigned = certificate.subject === certificate.issuer && certificate.verify(certificate.publicKey);
  return {
    sha256: certificate.fingerprint256.replaceAll(":", "").toLowerCase(), subject: certificate.subject.replaceAll("\n", ", ").slice(0, 300),
    notAfter: certificate.validTo.slice(0, 40), selfSigned, certPem: certificate.toString(),
  };
}
