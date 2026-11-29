import { randomBytes } from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import { makeSelfSigned } from "./self-signed.ts";

/**
 * An in-memory FTP server for the provider tests (S30): explicit or implicit FTPS or plain FTP, passive mode only, with
 * knobs for what a real server may lack or get wrong (MDTM, MFMT, EPSV, PROT P, a foreign PASV address, another leaf on the
 * data channel, a data connection that dies). It counts what a client must never send to a server it has not verified.
 * Names are latin1 strings: one character is one byte, as on the wire.
 */
export interface FakeFtpOptions {
  tls?: "none" | "explicit" | "implicit";
  /** Server features; vsftpd 3.0.3 has MDTM but neither MFMT nor MLSD. */
  features?: { mdtm?: boolean; mfmt?: boolean; mlsd?: boolean; epsv?: boolean };
  /** What `MDTM <time> <file>` does: sets the time, refuses, or answers 213 and changes nothing. */
  mdtmSet?: "ok" | "refuse" | "ignore";
  /** PROT P: accepted, or refused with 534. */
  protP?: "accept" | "refuse";
  /** PASV answers this address instead of the server's own (EPSV is then refused, as on a server behind NAT). */
  pasvAddress?: string;
  /** The leaf the DATA channel presents. "other" is one a verifying client must reject. */
  dataCertificate?: "same" | "other";
  /** require_ssl_reuse: a data connection that does not resume the control session is closed. */
  requireSessionReuse?: boolean;
  /** Kill the whole connection after this many bytes of a STOR or APPE data stream (once: the next upload goes through). */
  dropUploadAfter?: number;
  /** Answer 426 (and keep what arrived) after this many bytes of a STOR or APPE data stream, once; the connection stays. */
  uploadFails426After?: number;
  /** Files at start: latin1 path → content. Directories are made as needed. */
  files?: Record<string, { data: string | Buffer; mtimeNs?: bigint }>;
  /** The password the server accepts. */
  password?: string;
  /** The clock the listings are formatted against (recent entries show a time, old ones a year). */
  now?: () => Date;
}

interface Node { kind: "file" | "dir"; data: Buffer; mtimeNs: bigint }

export interface FakeFtpServer {
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly certPem: string;
  /** SHA-256 of the control certificate (hex), and of one the server does not present. */
  readonly pin: string;
  readonly otherPin: string;
  /** USER and PASS received while the connection was not protected (or on a plain server): credentials a client leaked. */
  credentials(): number;
  /** USER and PASS received over TLS (or on a plain server). */
  logins(): number;
  connections(): number;
  dataConnections(): number;
  /** Data connections that resumed the control TLS session, and ones that made a full handshake. */
  resumed(): number;
  fullHandshakes(): number;
  /** Bytes of file content received on STOR/APPE data channels. */
  contentBytes(): number;
  commands(): string[];
  read(path: string): Buffer | null;
  exists(path: string): boolean;
  list(): string[];
  put(path: string, data: string | Buffer, mtimeNs?: bigint): void;
  /** Every later `verb` is answered with `reply` (a full line such as "550 Permission denied."); null lifts it. */
  refuse(verb: string, reply: string | null): void;
  /** After the next successful RNTO, every `verb` is answered with `reply` (the rename went through, what follows does not). */
  refuseAfterRename(verb: string, reply: string): void;
  /** The next RNTO is carried out and the connection then dies without an answer. */
  dropAfterRename(): void;
  /** What `MDTM <time> <file>` does from now on. */
  setMdtmSet(mode: "ok" | "refuse" | "ignore"): void;
  /** Runs after a RETR has sent its data, before the 226. */
  onRetr: (() => void) | null;
  close(): Promise<void>;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (value: number) => String(value).padStart(2, "0");
const stamp = (ns: bigint) => {
  const date = new Date(Number(ns / 1_000_000n));
  return `${date.getUTCFullYear()}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}${two(date.getUTCHours())}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}`;
};

export async function startFakeFtpServer(options: FakeFtpOptions = {}): Promise<FakeFtpServer> {
  const mode = options.tls ?? "explicit";
  const features = { mdtm: true, mfmt: false, mlsd: false, epsv: true, ...options.features };
  const identity = makeSelfSigned("ftp.fixture.invalid");
  const other = makeSelfSigned("other.fixture.invalid");
  // One set of ticket keys for the control channel and the data channels of the same leaf: a data connection can then resume
  // the control session. The other leaf gets keys of its own, so it can only do a full handshake.
  const ticketKeys = randomBytes(48);
  const dataIdentity = options.dataCertificate === "other" ? other : identity;
  const dataTicketKeys = options.dataCertificate === "other" ? randomBytes(48) : ticketKeys;
  const nodes = new Map<string, Node>([["/", { kind: "dir", data: Buffer.alloc(0), mtimeNs: 0n }]]);
  const counters = { credentials: 0, logins: 0, connections: 0, data: 0, resumed: 0, full: 0, content: 0 };
  const log: string[] = [];
  let dropArmed = options.dropUploadAfter !== undefined;
  let failArmed = options.uploadFails426After !== undefined;
  let mdtmSetMode = options.mdtmSet ?? "ok";
  const forced = new Map<string, string>();
  let afterRename: [string, string] | null = null;
  let dropAfterRenameArmed = false;
  const hooks: { onRetr: (() => void) | null } = { onRetr: null };
  const sockets = new Set<net.Socket>();
  const listeners = new Set<net.Server>();

  const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
  const clock = options.now ?? (() => new Date());
  const nowNs = () => BigInt(clock().getTime()) * 1_000_000n;
  function put(path: string, data: string | Buffer, mtimeNs = nowNs()) {
    let at = parentOf(path);
    const chain: string[] = [];
    while (at !== "/" && !nodes.has(at)) { chain.push(at); at = parentOf(at); }
    for (const directory of chain.reverse()) nodes.set(directory, { kind: "dir", data: Buffer.alloc(0), mtimeNs });
    nodes.set(path, { kind: "file", data: Buffer.isBuffer(data) ? data : Buffer.from(data, "latin1"), mtimeNs });
  }
  for (const [path, file] of Object.entries(options.files ?? {})) put(path, file.data, file.mtimeNs);

  const childrenOf = (directory: string) => [...nodes.entries()]
    .filter(([path]) => path !== "/" && parentOf(path) === directory)
    .sort(([a], [b]) => Buffer.compare(Buffer.from(a, "latin1"), Buffer.from(b, "latin1")));
  const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

  function listLine(path: string, node: Node): string {
    const date = new Date(Number(node.mtimeNs / 1_000_000n));
    const recent = clock().getTime() - date.getTime() < 150 * 86_400_000;
    const when = recent ? `${MONTHS[date.getUTCMonth()]} ${String(date.getUTCDate()).padStart(2, " ")} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`
      : `${MONTHS[date.getUTCMonth()]} ${String(date.getUTCDate()).padStart(2, " ")}  ${date.getUTCFullYear()}`;
    return `${node.kind === "dir" ? "drwxr-xr-x" : "-rw-r--r--"}    1 1000     1000     ${String(node.kind === "dir" ? 4096 : node.data.length).padStart(10, " ")} ${when} ${nameOf(path)}`;
  }
  const mlsdLine = (path: string, node: Node) =>
    `type=${node.kind};size=${node.data.length};modify=${stamp(node.mtimeNs)}; ${nameOf(path)}`;

  function serve(plain: net.Socket, implicit: boolean) {
    sockets.add(plain);
    counters.connections++;
    plain.on("error", () => undefined);
    let control: net.Socket = plain;
    let secure = implicit;
    let user = "";
    let loggedIn = false;
    let protected_ = false;
    let renameFrom: string | null = null;
    let restart = 0;
    let waiting: ((socket: net.Socket) => void) | null = null;
    let ready: net.Socket | null = null;
    let pendingData: net.Server | null = null;
    let buffer = "";
    let queue: Promise<unknown> = Promise.resolve();

    const reply = (text: string) => { if (!control.destroyed) control.write(Buffer.from(text + "\r\n", "latin1")); };
    const needLogin = () => { if (!loggedIn) { reply("530 Please login with USER and PASS."); return true; } return false; };
    const resolve = (argument: string) => argument.startsWith("/") ? argument : `/${argument}`;
    const norm = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path);

    function attach(socket: tls.TLSSocket | net.Socket) {
      control = socket;
      socket.on("error", () => undefined);
      socket.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("latin1");
        let end: number;
        while ((end = buffer.indexOf("\r\n")) >= 0) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          queue = queue.then(() => command(line)).catch(() => undefined);
        }
      });
    }

    function dataSocket(): Promise<net.Socket> {
      return ready ? Promise.resolve(ready) : new Promise((resolveData) => { waiting = resolveData; });
    }
    function takeData(): Promise<net.Socket> {
      return dataSocket().then((socket) => { ready = null; waiting = null; return socket; });
    }
    function closeListener() { if (pendingData) { pendingData.close(); listeners.delete(pendingData); pendingData = null; } }

    async function openPassive(): Promise<number> {
      closeListener();
      ready = null;
      waiting = null;
      const accept = (socket: net.Socket) => {
        sockets.add(socket);
        counters.data++;
        socket.on("error", () => undefined);
        if (socket instanceof tls.TLSSocket) {
          if (socket.isSessionReused()) counters.resumed++; else counters.full++;
          if (options.requireSessionReuse && !socket.isSessionReused()) { socket.destroy(); return; }
        }
        if (waiting) { const resolveData = waiting; waiting = null; resolveData(socket); } else ready = socket;
      };
      const server = protected_
        ? tls.createServer({ key: dataIdentity.key, cert: dataIdentity.cert, ticketKeys: dataTicketKeys }, accept)
        : net.createServer(accept);
      server.on("tlsClientError", () => undefined);
      pendingData = server;
      listeners.add(server);
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      return (server.address() as net.AddressInfo).port;
    }

    async function send(payload: Buffer) {
      const socket = await takeData();
      await new Promise<void>((done) => socket.end(payload, done));
      closeListener();
    }

    async function receive(path: string, append: boolean) {
      const socket = await takeData();
      const chunks: Buffer[] = [];
      let total = 0;
      let dropped = false;
      let failed = false;
      await new Promise<void>((done) => {
        socket.on("data", (chunk: Buffer) => {
          counters.content += chunk.length;
          total += chunk.length;
          chunks.push(chunk);
          if (failArmed && total >= options.uploadFails426After! && !failed) {
            failed = true;
            failArmed = false;
            const existing = append ? (nodes.get(path)?.data ?? Buffer.alloc(0)) : Buffer.alloc(0);
            put(path, Buffer.concat([existing, ...chunks]));
            socket.destroy();
            done();
            return;
          }
          if (dropArmed && total >= options.dropUploadAfter! && !dropped) {
            dropped = true;
            dropArmed = false;
            // The part that arrived is kept (a real server keeps what it received), then the line dies silently.
            const existing = append ? (nodes.get(path)?.data ?? Buffer.alloc(0)) : Buffer.alloc(0);
            put(path, Buffer.concat([existing, ...chunks]));
            socket.destroy();
            control.destroy();
            done();
          }
        });
        socket.on("end", () => done());
        socket.on("close", () => done());
        // The peer may have finished before this listener existed.
        if (socket.readableEnded || socket.destroyed) done();
      });
      closeListener();
      if (failed) { reply("426 Failure writing network stream."); return false; }
      if (dropped) return false;
      const existing = append ? (nodes.get(path)?.data ?? Buffer.alloc(0)) : Buffer.alloc(0);
      put(path, Buffer.concat([existing, ...chunks]));
      return true;
    }

    async function command(line: string) {
      const space = line.indexOf(" ");
      const verb = (space < 0 ? line : line.slice(0, space)).toUpperCase();
      const argument = space < 0 ? "" : line.slice(space + 1);
      log.push(verb === "PASS" ? "PASS" : line);
      const override = forced.get(verb);
      if (override !== undefined) return reply(override);
      switch (verb) {
        case "USER":
          if (mode !== "none" && !secure) counters.credentials++; else counters.logins++;
          if (mode !== "none" && !secure) return reply("530 Please use AUTH TLS first.");
          user = argument;
          return reply("331 Please specify the password.");
        case "PASS":
          if (mode !== "none" && !secure) { counters.credentials++; return reply("530 Please use AUTH TLS first."); }
          if (user !== "" && argument === (options.password ?? "fixture-password")) { loggedIn = true; return reply("230 Login successful."); }
          return reply("530 Login incorrect.");
        case "AUTH": {
          if (mode !== "explicit" || !/^TLS$/i.test(argument)) return reply("504 Unsupported.");
          reply("234 Proceed with negotiation.");
          plain.removeAllListeners("data");
          secure = true;
          wrapControl();
          return;
        }
        case "PBSZ": return reply(secure ? "200 PBSZ set to 0." : "503 PBSZ needs a secure connection.");
        case "PROT":
          if (!secure) return reply("503 PROT needs a secure connection.");
          if (options.protP === "refuse" && /^P$/i.test(argument)) return reply("534 Request denied for policy reasons.");
          protected_ = /^P$/i.test(argument);
          return reply("200 PROT now " + (protected_ ? "Private." : "Clear."));
        case "FEAT": {
          const lines = ["211-Features:", ...(features.epsv ? [" EPSV"] : []), " PASV", ...(features.mdtm ? [" MDTM"] : []),
            ...(features.mfmt ? [" MFMT"] : []), ...(features.mlsd ? [" MLST type*;size*;modify*;unix.mode*;"] : []), " REST STREAM", " SIZE", " UTF8", "211 End"];
          return reply(lines.join("\r\n"));
        }
        case "OPTS": return reply("200 Always in UTF8 mode.");
        case "TYPE": case "STRU": case "MODE": case "NOOP": return reply("200 OK.");
        case "SYST": return reply("215 UNIX Type: L8");
        case "PWD": return needLogin() || reply('257 "/" is the current directory');
        case "CWD": {
          if (needLogin()) return;
          const node = nodes.get(norm(resolve(argument)));
          return reply(node?.kind === "dir" ? "250 Directory successfully changed." : "550 Failed to change directory.");
        }
        case "QUIT": reply("221 Goodbye."); control.end(); return;
        case "EPSV": {
          if (needLogin()) return;
          if (!features.epsv || options.pasvAddress !== undefined) return reply("500 Unknown command.");
          const port = await openPassive();
          return reply(`229 Entering Extended Passive Mode (|||${port}|)`);
        }
        case "PASV": {
          if (needLogin()) return;
          const port = await openPassive();
          const address = (options.pasvAddress ?? "127.0.0.1").replaceAll(".", ",");
          return reply(`227 Entering Passive Mode (${address},${port >> 8},${port & 255}).`);
        }
        case "REST": restart = Number(argument) || 0; return reply(`350 Restart position accepted (${restart}).`);
        case "LIST": case "MLSD": {
          if (needLogin()) return;
          if (verb === "MLSD" && !features.mlsd) return reply("500 Unknown command.");
          const target = norm(resolve(argument.replace(/^-\S+\s*/, "").replace(/^-\S+$/, "") || "/"));
          const node = nodes.get(target);
          if (!node) return reply("550 Failed to open directory.");
          reply("150 Here comes the directory listing.");
          const rows = node.kind === "dir" ? childrenOf(target) : [[target, node] as [string, Node]];
          const text = rows.map(([path, entry]) => (verb === "LIST" ? listLine(path, entry) : mlsdLine(path, entry)) + "\r\n").join("");
          await send(Buffer.from(text, "latin1"));
          return reply("226 Directory send OK.");
        }
        case "SIZE": {
          if (needLogin()) return;
          const node = nodes.get(norm(resolve(argument)));
          return node?.kind === "file" ? reply(`213 ${node.data.length}`) : reply("550 Could not get file size.");
        }
        case "MDTM": {
          if (needLogin()) return;
          if (!features.mdtm) return reply("500 Unknown command.");
          const set = /^(\d{14}(?:\.\d+)?) (.+)$/.exec(argument);
          if (set) {
            const node = nodes.get(norm(resolve(set[2])));
            if (!node || mdtmSetMode === "refuse") return reply("550 Could not set the file modification time.");
            if (mdtmSetMode !== "ignore") {
              const [, y, mo, d, h, mi, s] = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(set[1])!.map(Number) as unknown as number[];
              node.mtimeNs = BigInt(Date.UTC(y, mo - 1, d, h, mi, s)) * 1_000_000n;
            }
            return reply("213 Modification time set.");
          }
          const node = nodes.get(norm(resolve(argument)));
          return node?.kind === "file" ? reply(`213 ${stamp(node.mtimeNs)}`) : reply("550 Could not get file modification time.");
        }
        case "MFMT": {
          if (needLogin()) return;
          if (!features.mfmt) return reply("500 Unknown command.");
          const set = /^(\d{14}(?:\.\d+)?) (.+)$/.exec(argument);
          const node = set ? nodes.get(norm(resolve(set[2]))) : undefined;
          if (!set || !node) return reply("550 Could not set the file modification time.");
          const [, y, mo, d, h, mi, s] = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/.exec(set[1])!.map(Number) as unknown as number[];
          node.mtimeNs = BigInt(Date.UTC(y, mo - 1, d, h, mi, s)) * 1_000_000n;
          return reply(`213 Modify=${set[1]}; ${set[2]}`);
        }
        case "RETR": {
          if (needLogin()) return;
          const node = nodes.get(norm(resolve(argument)));
          const from = restart;
          restart = 0;
          if (node?.kind !== "file") return reply("550 Failed to open file.");
          reply("150 Opening BINARY mode data connection.");
          await send(node.data.subarray(from));
          hooks.onRetr?.();
          return reply("226 Transfer complete.");
        }
        case "STOR": case "APPE": {
          if (needLogin()) return;
          const path = norm(resolve(argument));
          const parent = nodes.get(parentOf(path));
          if (parent?.kind !== "dir" || nodes.get(path)?.kind === "dir") return reply("550 Permission denied.");
          reply("150 Ok to send data.");
          if (await receive(path, verb === "APPE")) reply("226 Transfer complete.");
          return;
        }
        case "DELE": {
          if (needLogin()) return;
          const path = norm(resolve(argument));
          if (nodes.get(path)?.kind !== "file") return reply("550 Delete operation failed.");
          nodes.delete(path);
          return reply("250 Delete operation successful.");
        }
        case "MKD": {
          if (needLogin()) return;
          const path = norm(resolve(argument));
          if (nodes.has(path) || nodes.get(parentOf(path))?.kind !== "dir") return reply("550 Create directory operation failed.");
          nodes.set(path, { kind: "dir", data: Buffer.alloc(0), mtimeNs: nowNs() });
          return reply(`257 "${path}" created`);
        }
        case "RMD": {
          if (needLogin()) return;
          const path = norm(resolve(argument));
          if (nodes.get(path)?.kind !== "dir" || childrenOf(path).length > 0) return reply("550 Remove directory operation failed.");
          nodes.delete(path);
          return reply("250 Remove directory operation successful.");
        }
        case "RNFR": {
          if (needLogin()) return;
          const path = norm(resolve(argument));
          if (!nodes.has(path)) return reply("550 RNFR command failed.");
          renameFrom = path;
          return reply("350 Ready for RNTO.");
        }
        case "RNTO": {
          if (needLogin()) return;
          const from = renameFrom;
          renameFrom = null;
          const to = norm(resolve(argument));
          if (from === null) return reply("503 RNFR required first.");
          const node = nodes.get(from);
          if (!node || nodes.get(parentOf(to))?.kind !== "dir") return reply("550 Rename failed.");
          // Like rename(2): an existing file is replaced silently.
          nodes.delete(from);
          nodes.set(to, node);
          // a directory takes what is below it along
          for (const [path, child] of [...nodes]) if (path.startsWith(from + "/")) { nodes.delete(path); nodes.set(to + path.slice(from.length), child); }
          if (dropAfterRenameArmed) { dropAfterRenameArmed = false; control.destroy(); return; }
          if (afterRename) { forced.set(afterRename[0], afterRename[1]); afterRename = null; }
          return reply("250 Rename successful.");
        }
        default: return reply("500 Unknown command.");
      }
    }

    // The raw connection is handed to a TLS server that never listens: it does the handshake and gives back the secure socket.
    function wrapControl(greet?: () => void) {
      const wrapper = tls.createServer({ key: identity.key, cert: identity.cert, ticketKeys }, (socket) => { attach(socket); greet?.(); });
      wrapper.on("tlsClientError", () => undefined);
      wrapper.emit("connection", plain);
    }
    if (implicit) {
      wrapControl(() => reply("220 fixture ready"));
    } else {
      attach(plain);
      reply("220 fixture ready");
    }
    plain.on("close", () => { closeListener(); });
  }

  const server = net.createServer((socket) => serve(socket, mode === "implicit"));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as net.AddressInfo;

  return {
    host: "127.0.0.1", port, certPem: identity.cert, pin: identity.pin, otherPin: other.pin,
    credentials: () => counters.credentials, logins: () => counters.logins, connections: () => counters.connections,
    dataConnections: () => counters.data, resumed: () => counters.resumed, fullHandshakes: () => counters.full, contentBytes: () => counters.content,
    commands: () => [...log],
    read: (path) => (nodes.get(path)?.kind === "file" ? Buffer.from(nodes.get(path)!.data) : null),
    exists: (path) => nodes.has(path),
    list: () => [...nodes.keys()].filter((path) => path !== "/").sort(),
    put,
    refuse: (verb, text) => { if (text === null) forced.delete(verb.toUpperCase()); else forced.set(verb.toUpperCase(), text); },
    dropAfterRename: () => { dropAfterRenameArmed = true; },
    refuseAfterRename: (verb, text) => { afterRename = [verb.toUpperCase(), text]; },
    setMdtmSet: (mode) => { mdtmSetMode = mode; },
    get onRetr() { return hooks.onRetr; },
    set onRetr(value) { hooks.onRetr = value; },
    close: () => new Promise<void>((done) => {
      for (const socket of sockets) socket.destroy();
      for (const listener of listeners) listener.close();
      server.close(() => done());
    }),
  };
}
