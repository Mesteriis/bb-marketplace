import { Client, FTPError } from "basic-ftp";
import { createHash } from "node:crypto";
import { Readable, type Writable } from "node:stream";
import tls from "node:tls";
import type { TlsPin } from "../../core/connection-profile.ts";
import { CommanderError } from "../../core/errors.ts";

/**
 * One control connection to an FTP or FTPS server (ADR 0003 §6). What it guarantees, in the order a connection goes:
 * - with TLS, the server's leaf has exactly the pinned SHA-256 (or passes the system trust store when there is no pin)
 *   BEFORE `USER` or `PASS` leave this process; there is no fallback to clear text;
 * - `PBSZ 0` and `PROT P` are answered 200 before login, otherwise the connection is refused: no data channel is ever clear;
 * - the data channel uses the same TLS options, so its leaf is checked the same way; a resumed session is the control session
 *   of THIS connection (basic-ftp offers `ftp.socket.getSession()` and nothing else) and a full handshake is checked in full;
 * - passive mode is the library's own: EPSV first, then PASV, and a PASV address other than the control host is refused
 *   before any connection to it. This file never forces a passive mode, never replaces `prepareTransfer` and never sets
 *   `allowSeparateTransferHost`: a test reads the sources to make sure of it.
 * Names are bytes: the control connection is latin1, one character per byte.
 */
export interface FtpConfig {
  host: string;
  port: number;
  /** The profile's root directory on the server, absolute. */
  root: string;
  username: string;
  tls: "explicit" | "implicit" | "none";
  tlsPin: TlsPin | null;
  plaintextConsent: boolean;
}

/** Test seam: a request is about to go out. May wait; never set outside tests. */
export interface FtpHooks {
  beforeRequest?(request: { command: string }): Promise<void> | void;
}

export interface Reply { code: number; message: string }

const TLS_FAILURE = /^(CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO|ERR_TLS_CERT|ERR_SSL|HOSTNAME_MISMATCH|EPROTO|ERR_OSSL)/;
const tlsRejected = () => new CommanderError("connection_failed", "The server's TLS certificate was rejected", false, "tls_rejected");
const CONNECT_RETRIES = 3;
const cancelled = () => new CommanderError("cancelled", "Cancelled");

/** Wraps what basic-ftp or the socket threw as a CommanderError that names nothing the server said. */
export function translateTransportError(error: unknown, pinFailed: () => boolean): CommanderError {
  if (error instanceof CommanderError) return error;
  const failure = (error ?? {}) as { code?: unknown; name?: string; message?: string };
  if (pinFailed() || (typeof failure.code === "string" && TLS_FAILURE.test(failure.code))) return tlsRejected();
  if (failure.name === "AbortError") return cancelled();
  // basic-ftp refuses a PASV address other than the control host before it connects there: certain, and not worth a retry.
  if (/PASV returned another host/.test(failure.message ?? "")) {
    return new CommanderError("connection_failed", "The server offered a data address other than its own; refused", false);
  }
  return new CommanderError("connection_failed", "The connection to the server failed", true);
}

export class FtpConnection {
  readonly client: Client;
  /** FEAT of the server: the commands it names, upper case. */
  features = new Map<string, string>();
  private pinFailed = false;
  private requestCount = 0;
  /** The server's greeting line (the 220 text), for the owner's probe. */
  banner = "";
  /** True when the TLS connection is protected on the control and data channels. */
  secure = false;
  /** Set when something happened that leaves the connection in an unknown state (a transfer cut short): do not reuse it. */
  poisoned = false;

  private constructor(private readonly config: FtpConfig, private readonly hooks: FtpHooks) {
    // Only the default options: allowSeparateTransferHost stays false, prepareTransfer stays the library's.
    this.client = new Client(30_000);
    this.client.ftp.encoding = "latin1";
  }

  get closed(): boolean {
    return this.poisoned || this.client.closed;
  }

  requests(): number {
    return this.requestCount;
  }

  close(): void {
    this.client.close();
  }

  /**
   * Leaves politely: QUIT, and the answer, before the sockets go. vsftpd 3.0.3 dies when a TLS control connection is dropped
   * under it (measured on the stand: the container restarted), taking every other session with it. Never throws.
   */
  async quit(): Promise<void> {
    try {
      if (!this.client.closed && !this.poisoned) {
        await Promise.race([this.client.send("QUIT"), new Promise((resolve) => setTimeout(resolve, 2000))]);
        // The TLS close too: close_notify, then the FIN, and only then the socket is dropped.
        const socket = this.client.ftp.socket;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1000);
          socket.once("close", () => { clearTimeout(timer); resolve(); });
          socket.end();
        });
      }
    } catch {
      // the server may close the connection right after its answer
    } finally {
      this.client.close();
    }
  }

  private tlsOptions(): tls.ConnectionOptions {
    const { host, tlsPin } = this.config;
    const options: tls.ConnectionOptions = {
      host,
      // An IP address is not a valid SNI name; the pin or the certificate's address decides.
      ...(/^[\d.]+$|:/.test(host) ? {} : { servername: host }),
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
    };
    if (tlsPin !== null) {
      options.ca = [tlsPin.certPem];
      // The chain check above is not enough on its own and does not replace this: the exact leaf, by SHA-256.
      options.checkServerIdentity = (_name, cert) => {
        const actual = cert.raw ? createHash("sha256").update(cert.raw).digest("hex") : null;
        if (actual === tlsPin.sha256) return undefined;
        this.pinFailed = true;
        return new Error("pin mismatch");
      };
    }
    return options;
  }

  /** One request is about to start: counted, gated, and never started for a cancelled call. */
  async begin(command: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw cancelled();
    this.requestCount++;
    await this.hooks.beforeRequest?.({ command });
    if (signal.aborted) throw cancelled();
  }

  /** A reply of any code. A 4xx or 5xx is a reply, not an exception; the connection staying alive is the caller's to see. */
  async reply(command: string, signal: AbortSignal): Promise<Reply> {
    await this.begin(command.split(" ")[0], signal);
    try {
      const answer = await this.client.send(command);
      return { code: answer.code, message: answer.message };
    } catch (error) {
      if (error instanceof FTPError) return { code: error.code, message: error.message };
      throw translateTransportError(error, () => this.pinFailed);
    }
  }

  async list(path: string, signal: AbortSignal): Promise<string> {
    await this.begin("LIST", signal);
    let raw = "";
    this.client.parseList = (text) => { raw = text; return []; };
    try {
      await this.client.list(path);
      return raw;
    } catch (error) {
      if (error instanceof FTPError) throw new CommanderError(error.code === 550 || error.code === 450 ? "not_found" : "connection_failed", "The server refused the listing", false);
      throw translateTransportError(error, () => this.pinFailed);
    }
  }

  /** Downloads from `startAt` into `destination`; the caller ends the transfer early by destroying the connection. */
  async download(destination: Writable, path: string, startAt: number, signal: AbortSignal): Promise<void> {
    await this.begin("RETR", signal);
    try {
      await this.client.downloadTo(destination, path, startAt);
    } catch (error) {
      if (error instanceof FTPError) throw new CommanderError(error.code === 550 ? "not_found" : "connection_failed", "The server refused the transfer", false);
      throw translateTransportError(error, () => this.pinFailed);
    }
  }

  /**
   * `STOR` (create or truncate) or `APPE` (append) of `content`. A reply refusal is a definite failure, anything else is not.
   * The data socket is ended only after its TLS handshake is done: the library starts piping as soon as the cipher is known,
   * and a source that ends at once (an empty file) closes the TCP connection under a handshake that is still running.
   */
  async upload(content: Buffer, path: string, append: boolean, signal: AbortSignal): Promise<void> {
    await this.begin(append ? "APPE" : "STOR", signal);
    const source = new Readable({
      read: () => {
        void this.dataSocketSecure().then(() => { source.push(content); source.push(null); });
      },
    });
    try {
      if (append) await this.client.appendFrom(source, path);
      else await this.client.uploadFrom(source, path);
    } catch (error) {
      if (error instanceof FTPError) throw new FtpRefusal(error.code);
      throw translateTransportError(error, () => this.pinFailed);
    }
  }

  private dataSocketSecure(): Promise<void> {
    const socket = this.client.ftp.dataSocket;
    // `_secureEstablished` is the TLS socket's own flag for a finished handshake; where it is missing, the event is awaited.
    if (!(socket instanceof tls.TLSSocket) || (socket as unknown as { _secureEstablished?: boolean })._secureEstablished === true) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => finish(), 10_000);
      const finish = () => {
        clearTimeout(timer);
        socket.off("secureConnect", finish);
        socket.off("close", finish);
        socket.off("error", finish);
        resolve();
      };
      socket.once("secureConnect", finish);
      socket.once("close", finish);
      socket.once("error", finish);
    });
  }

  static async open(config: FtpConfig, password: string, hooks: FtpHooks, signal: AbortSignal): Promise<FtpConnection> {
    const connection = new FtpConnection(config, hooks);
    const stop = () => connection.client.close();
    signal.addEventListener("abort", stop, { once: true });
    try {
      await connection.begin("CONNECT", signal);
      const { client } = connection;
      try {
        // A server that is restarting accepts the TCP connection and drops it (or refuses it) before it speaks: nothing has
        // been sent yet, so the connect is tried again a few times, never after a certificate was rejected.
        for (let attempt = 0; ; attempt++) {
          try {
            const greeting = config.tls === "implicit"
              ? await client.connectImplicitTLS(config.host, config.port, connection.tlsOptions())
              : await client.connect(config.host, config.port);
            connection.banner = greeting.message.replace(/^\d{3}[ -]/, "").split("\n")[0].slice(0, 200);
            break;
          } catch (error) {
            const translated = translateTransportError(error, () => connection.pinFailed);
            if (attempt >= CONNECT_RETRIES || signal.aborted || error instanceof FTPError || translated.reason === "tls_rejected") throw error;
            await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
          }
        }
        if (config.tls === "explicit") await client.useTLS(connection.tlsOptions());
      } catch (error) {
        if (signal.aborted) throw cancelled();
        // `AUTH TLS` refused: the server offers no TLS, and nothing falls back to clear text.
        if (error instanceof FTPError) throw new CommanderError("connection_failed", "The server does not offer TLS", false);
        throw translateTransportError(error, () => connection.pinFailed);
      }
      connection.secure = config.tls !== "none";
      if (connection.secure) {
        // Before the first credential: the data channel must be protected, or nothing goes on.
        for (const command of ["PBSZ 0", "PROT P"]) {
          const answer = await connection.reply(command, signal);
          if (answer.code !== 200) {
            client.close();
            throw new CommanderError("connection_failed", "The server does not protect the data channel", false);
          }
        }
      }
      await connection.begin("USER", signal);
      try {
        await client.login(config.username, password);
      } catch (error) {
        if (signal.aborted) throw cancelled();
        if (error instanceof FTPError) {
          throw error.code === 421 || error.code === 450 || error.code === 451
            ? new CommanderError("connection_failed", "The server is not ready", true)
            : new CommanderError("auth_failed", "The server rejected the credentials");
        }
        throw translateTransportError(error, () => connection.pinFailed);
      }
      const type = await connection.reply("TYPE I", signal);
      if (type.code !== 200) throw new CommanderError("connection_failed", "The server refused binary mode", false);
      const feat = await connection.reply("FEAT", signal);
      if (feat.code === 211) {
        for (const line of feat.message.split("\n").slice(1, -1)) {
          const [name, ...rest] = line.trim().split(" ");
          if (name) connection.features.set(name.toUpperCase(), rest.join(" "));
        }
      }
      client.availableListCommands = connection.features.has("MLST") ? ["MLSD", "LIST -a", "LIST"] : ["LIST -a", "LIST"];
      if (connection.features.has("MLST")) await connection.reply("OPTS MLST type;size;modify;unix.mode;", signal);
      return connection;
    } catch (error) {
      connection.client.close();
      throw error instanceof CommanderError ? error : translateTransportError(error, () => connection.pinFailed);
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }
}

/** The server answered a transfer with an error code: the command was certainly not applied. */
export class FtpRefusal extends Error {
  constructor(readonly code: number) {
    super(`FTP reply ${code}`);
    this.name = "FtpRefusal";
  }
}
