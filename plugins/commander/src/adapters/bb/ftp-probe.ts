import net from "node:net";
import tls from "node:tls";
import { CommanderError } from "../../core/errors.ts";
import type { ConnectionProfile } from "../../core/connection-profile.ts";
import type { TlsCandidate } from "../../core/wire/rpc.ts";
import { FtpConnection, type FtpConfig, type FtpHooks } from "./ftp-session.ts";
import { wirePath } from "./ftp-wire.ts";
import { describeCertificate, fetchCertificate } from "./pinned-tls.ts";
import type { ProbeOutcome, ProfileChecker } from "./profile-ops.ts";

/**
 * The owner's check of an FTP or FTPS profile (`profile_test`). It writes NOTHING: no trial file, no directory. It shows the
 * certificate to pin (a handshake without credentials), then connects the way the provider does (the pin on the control
 * channel, `PROT P`, sign-in), reads FEAT, and lists the root, which exercises the passive mode and the TLS of the data
 * channel too. FTP has no atomic create: the outcome always says so (`atomicCreate: false`), so writing needs the owner's
 * check-window consent.
 */
export function ftpConfigOf(profile: Extract<ConnectionProfile, { protocol: "ftp" }>): FtpConfig {
  return {
    host: profile.host, port: profile.port, root: profile.root, username: profile.username, tls: profile.tls, tlsPin: profile.tlsPin,
    plaintextConsent: profile.plaintextConsent,
  };
}

/** The certificate of an explicit-FTPS server: the plain greeting, `AUTH TLS`, then the handshake only; nothing is trusted or sent. */
export function fetchExplicitCertificate(host: string, port: number, signal: AbortSignal): Promise<TlsCandidate> {
  return new Promise<TlsCandidate>((resolve, reject) => {
    const socket = net.connect({ host, port });
    let step: "greeting" | "auth" = "greeting";
    let buffer = "";
    const fail = (error: CommanderError) => { socket.destroy(); signal.removeEventListener("abort", stop); reject(error); };
    const stop = () => fail(new CommanderError("cancelled", "Cancelled"));
    const refuse = () => fail(new CommanderError("connection_failed", "The server does not offer TLS", false));
    if (signal.aborted) { stop(); return; }
    signal.addEventListener("abort", stop, { once: true });
    socket.setTimeout(10_000, () => fail(new CommanderError("connection_failed", "The connection to the server failed", true)));
    socket.on("error", () => fail(new CommanderError("connection_failed", "The connection to the server failed", true)));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      const lines = buffer.split("\r\n");
      const last = lines.filter(Boolean).at(-1) ?? "";
      if (!/^\d{3} /.test(last)) return;
      buffer = "";
      if (step === "greeting") {
        if (!last.startsWith("220")) return refuse();
        step = "auth";
        socket.write("AUTH TLS\r\n");
        return;
      }
      if (!last.startsWith("234")) return refuse();
      socket.removeAllListeners("data");
      const secure = tls.connect({ socket, host, servername: /^[\d.:]+$/.test(host) ? undefined : host, rejectUnauthorized: false });
      secure.once("error", () => fail(new CommanderError("connection_failed", "The connection to the server failed", true)));
      secure.once("secureConnect", () => {
        const leaf = secure.getPeerCertificate(true);
        signal.removeEventListener("abort", stop);
        secure.destroy();
        socket.destroy();
        try {
          resolve(describeCertificate(leaf.raw));
        } catch {
          reject(new CommanderError("connection_failed", "The server's certificate could not be read", false));
        }
      });
    });
  });
}

export function createFtpChecker(deps: { hooks?: FtpHooks } = {}): ProfileChecker {
  return {
    supports: (protocol) => protocol === "ftp",
    async probe({ profile, secret, signal }): Promise<ProbeOutcome> {
      if ("config" in profile || profile.protocol !== "ftp") throw new CommanderError("unsupported", "The server cannot do this operation");
      if (secret === null || !("password" in secret)) throw new CommanderError("auth_failed", "The saved secret is missing", false, "credential_missing");
      const config = ftpConfigOf(profile);
      let candidate: TlsCandidate | null = null;
      if (config.tls !== "none") {
        try {
          candidate = config.tls === "implicit" ? await fetchCertificate(config.host, config.port, signal) : await fetchExplicitCertificate(config.host, config.port, signal);
        } catch (error) {
          if (error instanceof CommanderError && error.code === "cancelled") throw error;
        }
      }
      const steps: ProbeOutcome["steps"] = [];
      let live: FtpConnection;
      try {
        live = await FtpConnection.open(config, secret.password, deps.hooks ?? {}, signal);
      } catch (error) {
        // A certificate that is not the pinned one (or not trusted, without a pin): the owner sees the one to pin, nothing was sent.
        if (error instanceof CommanderError && error.reason === "tls_rejected") return { tls: candidate, steps: [{ id: "tls", ok: false }], cleanup: "none", observed: null };
        throw error;
      }
      try {
        if (config.tls !== "none") steps.push({ id: "tls_control", ok: true }, { id: "prot_p", ok: true });
        steps.push({ id: "login", ok: true });
        for (const feature of ["EPSV", "MDTM", "MFMT", "MLST"]) steps.push({ id: `feat_${feature.toLowerCase()}`, ok: live.features.has(feature) });
        let listed = false;
        try {
          await live.list(wirePath(config.root, { segments: [] }), signal);
          listed = true;
        } catch (error) {
          if (error instanceof CommanderError && error.code === "cancelled") throw error;
          // a data channel whose certificate is not the pinned one is the owner's to know, not a silent "no"
          if (error instanceof CommanderError && error.reason === "tls_rejected") return { tls: candidate, steps: [...steps, { id: "tls_data", ok: false }], cleanup: "none", observed: null };
        }
        if (config.tls !== "none" && listed) steps.push({ id: "tls_data", ok: true });
        steps.push({ id: "list_root", ok: listed });
        steps.push({ id: "atomic_create", ok: false });
        return {
          tls: candidate, steps, cleanup: "none",
          // keepsTime: the server advertises MFMT (the setting of a copy's time); an unproven claim is the provider's to confirm by a read-back.
          observed: { server: live.banner === "" ? null : live.banner, etag: null, atomicCreate: false, atomicReplace: false, versioning: null, keepsTime: live.features.has("MFMT") },
        };
      } finally {
        await live.quit();
      }
    },
  };
}
