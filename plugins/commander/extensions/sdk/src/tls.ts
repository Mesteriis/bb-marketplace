import { createHash } from "node:crypto";
import type { TLSSocket } from "node:tls";

export interface TlsLeafEvidence {
  tlsLeafSha256: string;
  tlsAuthorized: boolean;
}

/** Call after secureConnect and before using any credential on this socket. */
export function tlsLeafEvidence(socket: TLSSocket): TlsLeafEvidence {
  const leaf = socket.getPeerCertificate(true)?.raw;
  if (!leaf?.length) throw new Error("TLS peer certificate is unavailable");
  return { tlsLeafSha256: createHash("sha256").update(leaf).digest("hex"), tlsAuthorized: socket.authorized };
}
