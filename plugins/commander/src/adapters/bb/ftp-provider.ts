// FileProvider for FTP and FTPS (stage 2b, ADR 0003, task 12). One control connection, used one request at a time; data
// connections are the library's passive ones (see ftp-session.ts for what is guaranteed about TLS and addresses).
//
// What FTP cannot do, and what this provider does about it:
// - There is no "create if absent" and no conditional write: STOR and RNTO replace silently. So every write, rename and
//   removal has a CHECK WINDOW (look, then act; a concurrent writer in between is lost) and is declared only with the owner's
//   `checkWindowConsent` (WriteAccess). Without it the planner answers unsupported/capability_write before the first byte.
//   `atomicReplace` is never declared: a replacement is refused as unsupported/capability_atomicReplace before it touches anything.
// - A write goes to a temporary name beside the target (STOR, then APPE per chunk) and is published by RNTO. An interrupted
//   transfer leaves the temp; the runner's reconciliation removes it. A failure whose outcome is not certain is outcome_unknown.
// - Times: MLSD gives seconds or better, LIST gives minutes and, for old entries, no time at all; MDTM gives seconds. LIST
//   times carry no zone: they are read as UTC (a server in another zone is wrong by its offset, which is why MDTM refines
//   every listed file when the server has it). A copy's time is set with MFMT or `MDTM <time> <file>` and read back; only a
//   confirmed set makes `keepsCopyTime` true (vsftpd has no MFMT; it does the MDTM set).
// - Names are bytes. A name that is not UTF-8 is a raw-bytes name; names with CR, LF or NUL are refused (they would split a command).
import { createHash } from "node:crypto";
import { Writable } from "node:stream";
import { CommanderError } from "../../core/errors.ts";
import type { ProbeObservation, SecretInput, WriteAccess } from "../../core/connection-profile.ts";
import { entryFingerprint, type Capability, type Endpoint, type Entry, type Fingerprint } from "../../core/model.ts";
import { identityProven, isDoubtful, timeVerdict } from "../../core/proof.ts";
import { join, type NameSegment, type ResourcePath } from "../../core/path.ts";
import type { FileProvider, ListPage, TempWriteSession } from "../../core/provider.ts";
import { FtpConnection, FtpRefusal, type FtpConfig, type FtpHooks, type Reply } from "./ftp-session.ts";
import { formatMdtm, parseListing, parseMdtm, wirePath } from "./ftp-wire.ts";

export interface FtpProviderDeps {
  endpoint: Endpoint;
  config: FtpConfig;
  /** The password of the profile's current target; read once per connection, when it is opened. Never logged. */
  secret(signal: AbortSignal): Promise<Extract<SecretInput, { password: string }>>;
  /** What the profile allows now. Re-read at every use, so the owner's consent takes effect without a restart. */
  access(observed: ProbeObservation): WriteAccess;
  hooks?: FtpHooks;
  now?: () => Date;
  /** The key of the lock the providers of one SERVER share (host and port, whatever their roots); default the same. */
  lockKey?: string;
  lockTimeoutMs?: number;
  /**
   * Where the marks of files whose copy time was not confirmed are kept between runs (Commander's storage, per target). A time
   * the server made up at upload is not the source's: without the mark a restart would take it for one and sync could
   * overwrite newer content with older. Absent: kept in memory only (tests).
   */
  unproven?: UnprovenStore;
}

/**
 * Marks are rows keyed by path AND fingerprint: a path can have several (two providers staging different content for the same
 * name, in either order of publication), a mark is only ever ADDED and never replaces another, and it acts when ANY mark of the
 * path equals the file's current fingerprint (size and time on the server). An outdated mark is harmless; nothing is deleted.
 * The value says which path and fingerprint (`encodeMark`): a directory rename can then find the marks below it.
 */
export interface UnprovenStore {
  has(pathId: string, fingerprintId: string): Promise<boolean>;
  add(pathId: string, fingerprintId: string, value: string): Promise<void>;
  /** Every mark with its value (a directory rename only). */
  all(): Promise<{ value: string }[]>;
}

export interface FtpProvider extends FileProvider {
  requests(): number;
  close(): void;
}

/**
 * One lock per target for the providers of this process: "write the marks, then RNFR/RNTO" (a publication, a file or directory
 * rename, with the listing of the marks below a directory) runs whole under it, so two providers of one target cannot interleave
 * a mark and its rename. Reads (stat, listing) never take it. It is held for one operation only: a wait that exceeds `timeoutMs`
 * (or is cancelled) is a refusal BEFORE the rename (retryable), never a partial action. Other FTP clients are outside this model.
 */
interface TargetLock { held: boolean; waiters: { grant(): void }[] }
const targetLocks = new Map<string, TargetLock>();
async function underTargetLock<T>(key: string, timeoutMs: number, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  let lock = targetLocks.get(key);
  if (!lock) { lock = { held: false, waiters: [] }; targetLocks.set(key, lock); }
  const mine = lock;
  if (mine.held) {
    // An explicit queue: a waiter that gives up (timeout, cancel) only takes itself out of it; the holder and the others are not touched.
    await new Promise<void>((resolve, reject) => {
      const waiter = { grant: () => { clearTimeout(timer); signal.removeEventListener("abort", onAbort); resolve(); } };
      const leave = (error: CommanderError) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        mine.waiters.splice(mine.waiters.indexOf(waiter), 1);
        reject(error);
      };
      const timer = setTimeout(() => leave(new CommanderError("connection_failed", "Another change of this server is in progress; nothing was changed", true)), timeoutMs);
      const onAbort = () => leave(new CommanderError("cancelled", "Cancelled"));
      signal.addEventListener("abort", onAbort, { once: true });
      mine.waiters.push(waiter);
    });
  } else {
    mine.held = true;
  }
  try {
    return await work();
  } finally {
    // The lock passes straight to the next waiter (it stays held); with none left it is free and the key goes away.
    const next = mine.waiters.shift();
    if (next) next.grant();
    else { mine.held = false; if (targetLocks.get(key) === mine) targetLocks.delete(key); }
  }
}

const cancelled = () => new CommanderError("cancelled", "Cancelled");
const unavailable = () => new CommanderError("not_found", "Endpoint is unavailable");

function bytesOf(name: NameSegment): Buffer {
  return "t" in name ? Buffer.from(name.t, "utf8") : Buffer.from(name.b, "base64");
}

/** The reasons a server refuses an operation, from its reply: only what is certain. */
/** A server's word that the operation is forbidden (vsftpd, proftpd, pure-ftpd and others word it differently). */
const DENIED = /permission|permitted|denied|not allowed|access/i;
/** A server's word that a directory is not empty (proftpd, pure-ftpd: "Directory not empty"). */
const NOT_EMPTY = /not empty/i;
const notEmpty = () => new CommanderError("is_a_directory", "Directory is not empty", false, "not_empty");

/**
 * A reply's text without the echo of the path we sent. vsftpd, proftpd and pure-ftpd put it at the head: the code, the
 * path (absolute, relative, under the root or the last name; quoted or bare), then a colon. Only that head is cut; the
 * rest is the server's reason and stays whole, so a name such as "empty" never removes a word of it.
 */
function withoutPath(message: string, wire: string, path: ResourcePath): string {
  const names = wire.split("/").filter((name) => name !== "");
  const forms = new Set([wire, names.join("/"), names.slice(-path.segments.length).join("/"), names.at(-1) ?? ""]);
  const head = /^(\d{3}[ -])?\s*/.exec(message)![0];
  const rest = message.slice(head.length);
  for (const form of [...forms].filter((form) => form !== "").sort((a, b) => b.length - a.length)) {
    for (const quote of ['"', "'", ""]) {
      for (const slash of form.startsWith("/") ? [""] : ["", "/"]) {
        const echo = `${quote}${slash}${form}${quote}:`;
        if (rest.startsWith(echo)) return head + rest.slice(echo.length);
      }
    }
  }
  return message;
}

function refusal(reply: Reply | FtpRefusal): CommanderError {
  const code = reply instanceof FtpRefusal ? reply.code : reply.code;
  const text = reply instanceof FtpRefusal ? "" : reply.message;
  if (code === 530 || code === 532) return new CommanderError("auth_failed", "The server rejected the credentials");
  // The server dropped the connection or the transfer part-way: what was applied is not known.
  if (code === 421 || code === 426 || code === 451) return new CommanderError("outcome_unknown", "The outcome of the operation is unknown");
  if (code === 452 || code === 552) return new CommanderError("no_space", "The server has no space");
  if (DENIED.test(text)) return new CommanderError("permission_denied", "The server denied access");
  return new CommanderError("permission_denied", "The server refused the operation");
}

/** A collector that stops asking for more once it holds enough. */
class Collector extends Writable {
  readonly chunks: Buffer[] = [];
  total = 0;
  constructor(private readonly limit: number, private readonly full: () => void) { super(); }
  override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void) {
    const take = Math.min(chunk.length, this.limit - this.total);
    if (take > 0) { this.chunks.push(chunk.subarray(0, take)); this.total += take; }
    if (this.total >= this.limit && chunk.length >= take) this.full();
    done();
  }
}

export function createFtpProvider(deps: FtpProviderDeps): FtpProvider {
  const { config, endpoint } = deps;
  const now = deps.now ?? (() => new Date());
  let connection: FtpConnection | null = null;
  let shutDown = false;
  let requestsBefore = 0;
  let tail: Promise<void> = Promise.resolve();
  // A fact about the server, kept: a time set on a copy of this server was read back equal once (after a publish that went through).
  // A later failure to set a time spoils that one file's time, not the fact.
  let timeProven = false;
  // Files whose copy time could not be set (or read back): their listed time is the server's write time, so it is shown with
  // unknown precision and proves no order. One record per file in the store, valid while size and time are as published;
  // a store that cannot answer fails the call (nothing is shown without the marks). Without a store, kept in memory.
  const memory = new Map<string, string>();
  const marks: UnprovenStore = deps.unproven ?? {
    has: async (pathId, fingerprintId) => memory.has(`${pathId}:${fingerprintId}`),
    add: async (pathId, fingerprintId, value) => { memory.set(`${pathId}:${fingerprintId}`, value); },
    all: async () => [...memory.values()].map((value) => ({ value })),
  };
  const sha = (text: string) => createHash("sha256").update(text, "latin1").digest("hex");
  const encodeMark = (wire: string, fingerprint: string) => JSON.stringify({ p: Buffer.from(wire, "latin1").toString("base64"), f: fingerprint });
  const decodeMark = (value: string): { path: string; fingerprint: string } | null => {
    try {
      const parsed = JSON.parse(value) as { p?: unknown; f?: unknown };
      if (typeof parsed.p === "string" && typeof parsed.f === "string") return { path: Buffer.from(parsed.p, "base64").toString("latin1"), fingerprint: parsed.f };
    } catch {
      // not one of ours
    }
    return null;
  };
  const fingerprintOf = (entry: Pick<Entry, "size" | "mtimeNs">) => `${entry.size}:${entry.mtimeNs}`;
  // Read AFTER the server's listing (or stat) has been taken: a mark is written before the rename that publishes the file, so any
  // file the server shows already has its mark. One read per file, no cache between pages.
  const isMarked = async (entry: Entry, wire: string): Promise<Entry> =>
    entry.kind === "file" && await marks.has(sha(wire), sha(fingerprintOf(entry))) ? { ...entry, mtimePrecision: "unknown" } : entry;
  /** Adds a mark; a failure is the caller's to turn into a refusal BEFORE the rename that needs it. */
  const addMark = (wire: string, fingerprint: string) => marks.add(sha(wire), sha(fingerprint), encodeMark(wire, fingerprint));
  const lockKey = deps.lockKey ?? `${config.host.toLowerCase()}:${config.port}`;
  const underLock = <T>(signal: AbortSignal, work: () => Promise<T>) => underTargetLock(lockKey, deps.lockTimeoutMs ?? 30_000, signal, work);
  const access = () => deps.access({});

  const rootEntry = (): Entry => ({
    name: { t: config.host.slice(0, 200) }, kind: "dir", size: "0", mtimeNs: null, mtimePrecision: "unknown", mode: null, linkTarget: null, hidden: false,
  });

  /** One request at a time on the one control connection; a waiting call that is cancelled leaves the line without sending anything. */
  async function exclusive<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    if (signal.aborted) throw cancelled();
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => { release = resolve; });
    try {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(cancelled());
        signal.addEventListener("abort", onAbort, { once: true });
        previous.then(() => { signal.removeEventListener("abort", onAbort); resolve(); });
      });
    } catch (error) {
      void previous.then(release);
      throw error;
    }
    try {
      return await work();
    } finally {
      release();
    }
  }

  async function ensure(signal: AbortSignal): Promise<FtpConnection> {
    if (connection && !connection.closed) return connection;
    if (connection) { requestsBefore += connection.requests(); void connection.quit(); connection = null; }
    const secret = await deps.secret(signal);
    // Closed while the secret was being fetched: it is not used for a connection.
    if (shutDown) throw unavailable();
    signal.throwIfAborted();
    const opened = await FtpConnection.open(config, secret.password, deps.hooks ?? {}, signal);
    if (shutDown) { opened.close(); throw unavailable(); }
    return (connection = opened);
  }

  /**
   * Runs `work` on the connection. A mutation whose answer did not arrive is `outcome_unknown`; a refusal the server
   * answered (FtpRefusal) is a definite failure. A connection that broke is dropped and reopened by the next call.
   */
  async function use<T>(signal: AbortSignal, mutation: boolean, work: (live: FtpConnection) => Promise<T>): Promise<T> {
    return exclusive(signal, async () => {
      if (shutDown) throw unavailable();
      // Without consent a plaintext connection is refused before any connect.
      if (config.tls === "none" && !config.plaintextConsent) {
        throw new CommanderError("consent_required", "FTP without TLS needs the owner's consent");
      }
      if (signal.aborted) throw cancelled();
      const live = await ensure(signal);
      const onAbort = () => { live.poisoned = true; live.close(); };
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        return await work(live);
      } catch (error) {
        if (signal.aborted) throw cancelled();
        if (error instanceof CommanderError) {
          if (error.code === "connection_failed") {
            // A connection that broke while a mutation was under way leaves its outcome open; a refusal with the connection alive does not.
            const broke = live.client.closed && error.reason !== "tls_rejected";
            live.poisoned = true;
            if (mutation && broke) throw new CommanderError("outcome_unknown", "The outcome of the write is unknown");
          }
          throw error;
        }
        if (error instanceof FtpRefusal) throw refusal(error);
        live.poisoned = true;
        throw mutation
          ? new CommanderError("outcome_unknown", "The outcome of the write is unknown")
          : new CommanderError("connection_failed", "The connection to the server failed", true);
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    });
  }

  /** A mutation that failed with a transport error after the data may have left: its outcome is open. */
  function openOutcome(error: unknown): never {
    // A rejected certificate stops the data channel before any byte of content: that is certain, not open.
    if (error instanceof CommanderError && error.code === "connection_failed" && error.reason !== "tls_rejected") {
      throw new CommanderError("outcome_unknown", "The outcome of the write is unknown");
    }
    throw error;
  }

  const modifiedOf = (live: FtpConnection, reply: Reply) => (live.features.has("MDTM") ? parseMdtm(reply.message.replace(/^\d{3}\s*/, "")) : null);

  /** A 4xx answer is the server saying "not now": nothing is known about the entry, so nothing may be assumed. */
  function notNow(reply: Reply): CommanderError {
    return new CommanderError("connection_failed", "The server could not answer now", true, undefined);
  }

  /**
   * The entry as the server shows it, or null ONLY when its absence is confirmed: SIZE and CWD both said no and the parent's
   * listing, which did succeed, does not hold the name. An answer that is a refusal or an error proves nothing about absence
   * (a name that exists can be refused to SIZE and CWD alike) and is never taken for "free".
   */
  async function statFile(live: FtpConnection, wire: string, path: ResourcePath, signal: AbortSignal): Promise<Entry | null> {
    const name = path.segments.at(-1)!;
    const size = await live.reply(`SIZE ${wire}`, signal);
    if (size.code >= 400 && size.code < 500) throw notNow(size);
    if (size.code !== 213) {
      const dir = await live.reply(`CWD ${wire}`, signal);
      if (dir.code >= 400 && dir.code < 500) throw notNow(dir);
      if (dir.code === 250) {
        return { name, kind: "dir", size: "0", mtimeNs: null, mtimePrecision: "unknown", mode: null, linkTarget: null, hidden: "t" in name && name.t.startsWith(".") };
      }
      return statViaListing(live, path, signal);
    }
    const bytes = Number(/^\d{3}\s+(\d+)/.exec(size.message)?.[1]);
    let mtimeNs: string | null = null;
    let precision: Entry["mtimePrecision"] = "unknown";
    if (live.features.has("MDTM")) {
      const reply = await live.reply(`MDTM ${wire}`, signal);
      const time = reply.code === 213 ? modifiedOf(live, reply) : null;
      if (time) { mtimeNs = time.ns; precision = time.precision; }
    }
    return {
      name, kind: "file", size: String(bytes), mtimeNs, mtimePrecision: precision, mode: null, linkTarget: null,
      hidden: "t" in name && name.t.startsWith("."),
    };
  }

  /** Without a usable MDTM a file's time is what its parent's listing shows (minutes at best). */
  async function statViaListing(live: FtpConnection, path: ResourcePath, signal: AbortSignal): Promise<Entry | null> {
    const leaf = path.segments.at(-1)!;
    const parent = { segments: path.segments.slice(0, -1) };
    // A listing that fails is not "absent": the error goes up.
    const raw = await live.list(wirePath(config.root, parent), signal);
    const wanted = bytesOf(leaf);
    return parseListing(raw, now()).find((entry) => bytesOf(entry.name).equals(wanted)) ?? null;
  }

  async function statOn(live: FtpConnection, path: ResourcePath, signal: AbortSignal): Promise<Entry | null> {
    if (path.segments.length === 0) return rootEntry();
    const entry = await statFile(live, wirePath(config.root, path), path, signal);
    if (entry === null) return null;
    // No time from MDTM (the server lacks it or refused it): the listing's time is shown, as a time of unknown precision.
    const wire = wirePath(config.root, path);
    if (entry.kind === "file" && entry.mtimeNs === null) {
      const listed = await statViaListing(live, path, signal);
      return listed === null ? entry : isMarked(listed, wire);
    }
    return isMarked(entry, wire);
  }

  const stat = (path: ResourcePath, signal: AbortSignal) => use(signal, false, (live) => statOn(live, path, signal));

  async function listAll(live: FtpConnection, path: ResourcePath, signal: AbortSignal): Promise<Entry[]> {
    const wire = wirePath(config.root, path);
    const raw = await live.list(wire, signal);
    const seen = new Set<string>();
    const entries: Entry[] = [];
    for (const listed of parseListing(raw, now())) {
      const key = bytesOf(listed.name).toString("hex");
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(listed);
    }
    entries.sort((a, b) => Buffer.compare(bytesOf(a.name), bytesOf(b.name)));
    return entries;
  }

  /** MDTM refines the listed time of a file to seconds, for the files of the page only. */
  async function withSeconds(live: FtpConnection, parent: ResourcePath, page: Entry[], signal: AbortSignal): Promise<Entry[]> {
    if (!live.features.has("MDTM")) return page;
    const refined: Entry[] = [];
    for (const entry of page) {
      if (entry.kind !== "file" || entry.mtimePrecision === "s" || entry.mtimePrecision === "ms" || entry.mtimePrecision === "us" || entry.mtimePrecision === "ns") {
        refined.push(entry);
        continue;
      }
      const reply = await live.reply(`MDTM ${wirePath(config.root, join(parent, entry.name))}`, signal);
      const time = reply.code === 213 ? modifiedOf(live, reply) : null;
      refined.push(time ? { ...entry, mtimeNs: time.ns, mtimePrecision: time.precision } : entry);
    }
    return refined;
  }

  async function list(path: ResourcePath, opts: { cursor: string | null; limit: number }, signal: AbortSignal): Promise<ListPage> {
    return use(signal, false, async (live) => {
      const all = await listAll(live, path, signal);
      // A page resumes after the last name it returned, so names added while paging cannot shift one out or in twice.
      const after = opts.cursor === null ? null : Buffer.from(opts.cursor, "base64url");
      const rest = after === null ? all : all.filter((entry) => Buffer.compare(bytesOf(entry.name), after) > 0);
      const page = rest.slice(0, opts.limit);
      const last = page.at(-1);
      return {
        entries: await Promise.all((await withSeconds(live, path, page, signal)).map((entry) => isMarked(entry, wirePath(config.root, join(path, entry.name))))),
        cursor: rest.length > page.length && last !== undefined ? bytesOf(last.name).toString("base64url") : null,
      };
    });
  }

  async function read(path: ResourcePath, offset: bigint, length: number, expect: Fingerprint | null, signal: AbortSignal): Promise<Uint8Array> {
    return use(signal, false, async (live) => {
      const wire = wirePath(config.root, path);
      const current = await statOn(live, path, signal);
      if (current === null) throw new CommanderError("not_found", "Not found");
      if (current.kind !== "file") throw new CommanderError("is_a_directory", "Not a file");
      if (expect !== null && !identityProven(current, expect)) {
        throw new CommanderError("changed_since_plan", isDoubtful(current)
          ? "The server gives no exact time for this file (no MDTM), so it cannot be proven unchanged"
          : "The file changed");
      }
      const size = BigInt(current.size);
      if (length <= 0 || offset >= size) return new Uint8Array(0);
      const wanted = Number(size - offset < BigInt(length) ? size - offset : BigInt(length));
      const reachesEnd = offset + BigInt(wanted) >= size;
      const sink = new Collector(wanted, () => {
        // Enough bytes, and the file goes on: the transfer cannot be stopped cleanly, so this connection is given up.
        if (!reachesEnd) { live.poisoned = true; live.close(); }
      });
      try {
        await live.download(sink, wire, Number(offset), signal);
      } catch (error) {
        if (!(sink.total >= wanted && !reachesEnd)) throw error;
      }
      if (sink.total < wanted) throw new CommanderError("connection_failed", "The server ended the transfer early", true);
      const bytes = Buffer.concat(sink.chunks);
      if (expect !== null) {
        // The window was read on this connection, perhaps given up on the way: the version is checked again on a live one.
        const checking = live.closed ? await ensure(signal) : live;
        const after = await statOn(checking, path, signal);
        if (after === null || !identityProven(after, expect)) throw new CommanderError("changed_since_plan", "The file changed while it was read");
      }
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
    });
  }

  /** Sets a copy's time and reads it back: true only when the server shows the same second. */
  async function setTime(live: FtpConnection, wire: string, mtimeNs: string, signal: AbortSignal): Promise<boolean> {
    const stamp = formatMdtm(mtimeNs);
    if (live.features.has("MFMT")) {
      const set = await live.reply(`MFMT ${stamp} ${wire}`, signal);
      if (set.code !== 213 && set.code !== 200 && set.code !== 250) return false;
    } else if (live.features.has("MDTM")) {
      const set = await live.reply(`MDTM ${stamp} ${wire}`, signal);
      if (set.code < 200 || set.code >= 300) return false;
    } else {
      return false;
    }
    const back = await live.reply(`MDTM ${wire}`, signal);
    const time = back.code === 213 ? modifiedOf(live, back) : null;
    return time !== null && timeVerdict({ mtimeNs: time.ns, mtimePrecision: time.precision }, { mtimeNs, mtimePrecision: "s" }) === "equal";
  }

  function requireWindowWrite(capability: "write" | "rename" | "remove"): void {
    if (!access().write) throw new CommanderError("unsupported", `The endpoint does not support ${capability}`, false, `capability_${capability}`);
  }

  async function openWrite(target: ResourcePath, opts: { tempName: NameSegment; size?: string; mtimeNs?: string | null }, signal: AbortSignal) {
    requireWindowWrite("write");
    const parent = { segments: target.segments.slice(0, -1) };
    const tempPath = join(parent, opts.tempName);
    const tempWire = wirePath(config.root, tempPath);
    const targetWire = wirePath(config.root, target);
    const sourceTime = opts.mtimeNs ?? null;
    // What this write made, as the server showed it after the last step that went through: abort removes only that.
    let own: Fingerprint | null = null;
    let ownUncertain = false;
    const recordOwn = async (live: FtpConnection, stop: AbortSignal) => {
      try {
        const entry = await statOn(live, tempPath, stop);
        own = entry === null ? null : entryFingerprint(entry);
      } catch {
        ownUncertain = true;
      }
    };
    // The check window of the create: the temp name must be free; there is no exclusive create on the wire.
    await use(signal, true, async (live) => {
      if (await statOn(live, tempPath, signal) !== null) throw new CommanderError("already_exists", "The temporary name exists");
      try {
        await live.upload(Buffer.alloc(0), tempWire, false, signal);
      } catch (error) {
        openOutcome(error);
      }
      await recordOwn(live, signal);
    });
    let written = 0n;
    let finished = false;
    let broken = false;

    const session: TempWriteSession = {
      kind: "temp",
      tempPath,
      async write(offset, bytes, signal) {
        if (finished || broken) throw new CommanderError("internal", "The write session is closed");
        if (offset !== written) throw new CommanderError("internal", "Writes must arrive in order without gaps");
        if (bytes.length === 0) return;
        await use(signal, true, async (live) => {
          try {
            await live.upload(Buffer.from(bytes), tempWire, true, signal);
          } catch (error) {
            broken = true;
            openOutcome(error);
          }
          await recordOwn(live, signal);
        });
        written += BigInt(bytes.length);
      },
      async commit(opts, signal) {
        if (finished || broken) throw new CommanderError("internal", "The write session is closed");
        // FTP has no atomic replacement: refused before the target is touched. The temp stays for abort().
        if (opts.replace) throw new CommanderError("unsupported", "The endpoint does not support atomicReplace", false, "capability_atomicReplace");
        return use(signal, true, async (live) => {
          const timeConfirmed = sourceTime !== null && await setTime(live, tempWire, sourceTime, signal);
          await underLock(signal, async () => {
            // The check window of the publish: RNTO replaces a file silently, so the absence of the target is looked at first, UNDER the
            // lock and right before the rename: two publications of one name cannot both pass.
            if (await statOn(live, target, signal) !== null) throw new CommanderError("already_exists", "The target exists");
            // The mark of an unconfirmed time goes in BEFORE the rename: once RNTO has been sent its outcome may be unknown, and a
            // restart must already find the mark. If it cannot be stored nothing is renamed.
            if (sourceTime !== null && !timeConfirmed) {
              const staged = await statOn(live, tempPath, signal);
              if (staged === null || staged.kind !== "file") throw new CommanderError("changed_since_plan", "The temporary file is gone");
              try {
                await addMark(targetWire, fingerprintOf(staged));
              } catch {
                throw new CommanderError("connection_failed", "The mark of an unconfirmed time could not be stored; nothing was published", true);
              }
            }
            const from = await live.reply(`RNFR ${tempWire}`, signal);
            if (from.code !== 350) throw refusal(from);
            const to = await live.reply(`RNTO ${targetWire}`, signal);
            if (to.code !== 250) throw refusal(to);
          });
          // The rename went through: from here an error is not a refusal, the file IS published; the target is to be checked, not published again.
          finished = true;
          let published: Entry | null;
          try {
            published = await statOn(live, target, signal);
          } catch {
            throw new CommanderError("outcome_unknown", "The published file could not be confirmed");
          }
          if (published === null || published.kind !== "file" || BigInt(published.size) !== written) {
            throw new CommanderError("outcome_unknown", "The published file could not be confirmed");
          }
          if (timeConfirmed) timeProven = true;
          return entryFingerprint(published);
        });
      },
      async abort() {
        if (finished) return;
        const unsure = () => new CommanderError("outcome_unknown", "The temporary file may stay on the server");
        try {
          await use(AbortSignal.timeout(15_000), true, async (live) => {
            const stop = AbortSignal.timeout(15_000);
            const current = await statOn(live, tempPath, stop);
            // Gone already: nothing to remove.
            if (current === null) return;
            // Only what this write made is removed, and it must be PROVEN to be that: the entry exactly as the last confirmed step
            // left it (size and time, by the one rule of proof.ts). After a step that was cut there is no such proof ("not older"
            // is none: another writer's newer file of the same size passes it), so the file stays and the owner is told.
            const proven = current.kind === "file" && own !== null && !ownUncertain && !broken && identityProven(current, own);
            if (!proven) throw unsure();
            await live.reply(`DELE ${tempWire}`, stop);
            // The reply code is not trusted: the file must be seen gone.
            if (await statOn(live, tempPath, stop) !== null) throw unsure();
          });
        } catch (error) {
          throw error instanceof CommanderError && error.code === "outcome_unknown" ? error : unsure();
        }
        finished = true;
      },
    };
    return session;
  }

  async function rename(from: ResourcePath, to: ResourcePath,
    opts: { replace: boolean; expectTarget?: Fingerprint | "absent" }, signal: AbortSignal): Promise<void> {
    requireWindowWrite("rename");
    if (opts.replace) throw new CommanderError("unsupported", "The endpoint does not support atomicReplace", false, "capability_atomicReplace");
    return use(signal, true, async (live) => {
      await underLock(signal, async () => {
        // The checks are made under the lock, right before the rename: the source is there and the target is not (RNTO replaces silently).
        if (await statOn(live, from, signal) === null) throw new CommanderError("not_found", "Not found");
        // The check window: RNTO replaces silently, so the absence of the target is looked at first.
        if (await statOn(live, to, signal) !== null) {
          throw opts.expectTarget === "absent" ? new CommanderError("changed_since_plan", "The target appeared")
            : new CommanderError("already_exists", "The target exists");
        }
        if (opts.expectTarget !== undefined && opts.expectTarget !== "absent") throw new CommanderError("changed_since_plan", "The target is gone");
        // The marks that belong to what is being renamed move with it, and they are written BEFORE the rename (a rename whose
        // outcome is unknown must already have them at the new path). A mark that cannot be stored refuses the rename: nothing changed.
        const fromWire = wirePath(config.root, from);
        const toWire = wirePath(config.root, to);
        try {
          const source = await statOn(live, from, signal);
          if (source !== null && source.kind === "file" && await marks.has(sha(fromWire), sha(fingerprintOf(source)))) {
            await addMark(toWire, fingerprintOf(source));
          }
          if (source?.kind === "dir") {
            const below = `${fromWire}/`;
            for (const { value } of await marks.all()) {
              const mark = decodeMark(value);
              if (mark !== null && mark.path.startsWith(below)) await addMark(toWire + "/" + mark.path.slice(below.length), mark.fingerprint);
            }
          }
        } catch {
          throw new CommanderError("connection_failed", "The marks of unconfirmed times could not be moved; nothing was renamed", true);
        }
        const first = await live.reply(`RNFR ${fromWire}`, signal);
        if (first.code !== 350) throw refusal(first);
        const second = await live.reply(`RNTO ${toWire}`, signal);
        if (second.code !== 250) throw refusal(second);
      });
    });
  }

  async function remove(path: ResourcePath, opts: { kind: Entry["kind"]; expect?: Fingerprint }, signal: AbortSignal): Promise<void> {
    requireWindowWrite("remove");
    return use(signal, true, async (live) => {
      const current = await statOn(live, path, signal);
      if (current === null) throw new CommanderError("not_found", "Not found");
      // The check window: DELE has no condition, so the version is looked at right before it.
      if (opts.expect !== undefined && !identityProven(current, opts.expect)) throw new CommanderError("changed_since_plan", "The entry changed");
      const wire = wirePath(config.root, path);
      if (opts.kind === "dir") {
        if (current.kind !== "dir") throw new CommanderError("not_a_directory", "Not a directory");
        const answer = await live.reply(`RMD ${wire}`, signal);
        if (answer.code === 250) return;
        // Task 3c: FTP has no "not empty" status of its own; RMD itself is atomic on the server. A 550 whose text forbids the
        // operation is a refusal and nothing else, decided before any look. Otherwise a 550 is not empty only when its text
        // says so, or when the directory read right after holds something. Every other refusal stays what it is.
        // The server often repeats the path in its text; a name such as "access" must not read as a reason, so the path we
        // sent is cut out first. Then "not empty" wins over a forbidding word.
        if (answer.code === 550) {
          const text = withoutPath(answer.message, wire, path);
          if (NOT_EMPTY.test(text)) throw notEmpty();
          if (DENIED.test(text)) throw new CommanderError("permission_denied", "The server denied access");
          if ((await listAll(live, path, signal)).length > 0) throw notEmpty();
        }
        throw refusal(answer);
      }
      if (current.kind === "dir") throw new CommanderError("is_a_directory", "Is a directory");
      const answer = await live.reply(`DELE ${wire}`, signal);
      if (answer.code !== 250) throw refusal(answer);
    });
  }

  async function mkdir(path: ResourcePath, signal: AbortSignal): Promise<void> {
    return use(signal, true, async (live) => {
      const answer = await live.reply(`MKD ${wirePath(config.root, path)}`, signal);
      if (answer.code === 257 || answer.code === 250) return;
      if (await statOn(live, path, signal) !== null) throw new CommanderError("already_exists", "Already exists");
      const parent = { segments: path.segments.slice(0, -1) };
      if (await statOn(live, parent, signal) === null) throw new CommanderError("not_found", "The parent directory is missing");
      throw refusal(answer);
    });
  }

  const provider: FtpProvider = {
    endpoint,
    get keepsCopyTime() { return timeProven || access().keepsTime === true; },
    get capabilities(): ReadonlySet<Capability> {
      const set = new Set<Capability>(["list", "stat", "read", "seek", "mkdir"]);
      // Write, removal and rename all have a check window: they need the owner's consent (or a probe that proved atomicity).
      if (access().write) for (const capability of ["write", "remove", "rename"] as const) set.add(capability);
      return set;
    },
    list,
    stat,
    read,
    openWrite: (target, opts, signal) => openWrite(target, opts, signal),
    rename,
    remove,
    mkdir,
    requests: () => requestsBefore + (connection?.requests() ?? 0),
    close() { shutDown = true; void connection?.quit(); },
  };
  return provider;
}
