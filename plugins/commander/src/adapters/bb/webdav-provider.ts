// FileProvider for WebDAV (stage 2b, ADR 0003). A write goes through a temporary file beside the target and is published
// by MOVE: `Overwrite: F` creates atomically (the server refuses an existing name with 412), and a replacement is a MOVE
// conditional on the destination's ETag (`If: <dest> ([etag])`), only where the owner's probe proved that the server honours
// it (Go x/net/webdav and rclone have ETags and ignore or refuse every condition). A directory is never removed: DELETE of
// a collection is recursive on every server measured, so the removal of a collection is refused before a request is sent.
//
// Check windows, by design (ADR 0003 §3.2, §4):
// - the temp name is job-unique; "create the temp exclusively" is a look (PROPFIND) and an empty PUT whose status says whether
//   the name was free (201) or taken in between (204); nothing but this job's own name is ever touched;
// - remove of a file: PROPFIND, then DELETE; conditional (If: ([etag])) only where the probe proved DELETE honours it,
//   elsewhere a change in between is lost (the window of this removal, shown as "conditional" in the matrix);
// - read with `expect`: the version is looked up first and compared again with the ETag of the answer to the ranged GET.
import { createHash, randomBytes } from "node:crypto";
import { CommanderError } from "../../core/errors.ts";
import type { ProbeObservation, WriteAccess } from "../../core/connection-profile.ts";
import { entryFingerprint, type Capability, type Endpoint, type Entry } from "../../core/model.ts";
import { identityProven, matches } from "../../core/proof.ts";
import { displayPath, join, parent, type NameSegment, type ResourcePath } from "../../core/path.ts";
import { READ_CHUNK_MAX, type FileProvider, type ListPage, type TempWriteSession } from "../../core/provider.ts";
import {
  createDavTransport, davRefusal, discard, readBody, readHead, type DavConfig, type DavHooks, type DavReply, type DavSecret, type DavStream, type DavTransport,
} from "./webdav-client.ts";
import { childName, decodeHref, hrefOrigin, nameBytes, normalizeRoot, rootSegments, urlPathOf } from "./webdav-paths.ts";
import { parseMultistatus, type DavItem } from "./webdav-xml.ts";

/** The most a multistatus answer may hold (16 MiB: some 50 000 entries); a larger directory is refused, not buffered whole. */
const LISTING_MAX = 16 * 1024 * 1024;
const PROP_NS = "urn:commander:v1";
const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="${PROP_NS}"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getetag/><c:mtime-ns/><c:secret/></d:prop></d:propfind>`;

export interface WebdavProviderDeps {
  endpoint: Endpoint;
  config: DavConfig;
  /** The secret of the profile's current target; read once, when the first request is made. Never logged. */
  secret(signal: AbortSignal): Promise<DavSecret>;
  /** What the profile allows now, given what the server has shown (its `Server` header). Re-read at every use. */
  access(observed: ProbeObservation): WriteAccess;
  hooks?: DavHooks;
}

export interface WebdavProvider extends FileProvider {
  readonly writeKind: "temp";
  requests(): number;
  close(): void;
}

const cancelled = () => new CommanderError("cancelled", "Cancelled");
const nsOf = (ms: number) => (BigInt(ms) * 1_000_000n).toString();
const compare = (a: Buffer, b: Buffer) => Buffer.compare(a, b);
const DIGITS = /^(0|[1-9]\d{0,21})$/;

/** The property that keeps a copy's time: `<ns>|<etag of the version it was set on>`. A different ETag means a different file. */
export const bindTime = (ns: string, etag: string) => `${ns}|${etag}`;
function boundTime(raw: string | null, etag: string | null): string | null {
  if (raw === null || etag === null) return null;
  const cut = raw.indexOf("|");
  if (cut < 1) return null;
  const ns = raw.slice(0, cut);
  return DIGITS.test(ns) && raw.slice(cut + 1) === etag ? ns : null;
}

/** A strong ETag is awaited this many times, this long apart, and a proof waits this long after a write on a server with a weak ETag. */
const STRONG_TRIES = 4;
const STRONG_WAIT_MS = 600;
const SETTLE_MS = 1100;
/** A strong validator: the only ETag that proves bytes. A weak one (`W/"…"`) is a change detector for `If`, never a proof. */
const isStrongTag = (tag: string | null): tag is string => tag !== null && !tag.startsWith("W/");
const xmlEscape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function createWebdavProvider(deps: WebdavProviderDeps): WebdavProvider {
  const { config, endpoint } = deps;
  const root = normalizeRoot(config.root);
  const rootParts = rootSegments(root);
  let opened: Promise<DavTransport> | null = null;
  let transportNow: DavTransport | null = null;
  // A closed provider (its profile changed or was removed) is not usable again: no secret is read and nothing is sent.
  let shutDown = false;
  const unavailable = () => new CommanderError("not_found", "Endpoint is unavailable");

  const observed = (): ProbeObservation => {
    const server = transportNow?.server();
    return server === undefined ? {} : { server };
  };
  const access = () => deps.access(observed());

  function transport(signal: AbortSignal): Promise<DavTransport> {
    if (shutDown) return Promise.reject(unavailable());
    if (signal.aborted) return Promise.reject(cancelled());
    opened ??= deps.secret(signal).then((secret) => {
      // Closed while Vault was answering: the secret that arrives now is not used for a connection.
      if (shutDown) throw unavailable();
      return (transportNow = createDavTransport(config, secret, deps.hooks));
    }, (error: unknown) => {
      opened = null;
      throw error;
    });
    return opened;
  }

  /**
   * One request; a failure is a CommanderError. For a mutation, a broken connection leaves the outcome open: outcome_unknown.
   * An answer, even an error status, is returned to the caller, who knows what that status means for the request.
   */
  async function call(
    signal: AbortSignal, mutation: boolean,
    spec: { method: string; path: string; headers?: Record<string, string>; body?: Uint8Array | null },
  ): Promise<DavReply> {
    const live = await transport(signal);
    if (signal.aborted) throw cancelled();
    if (shutDown) throw unavailable();
    try {
      return await live.request({ ...spec, signal });
    } catch (error) {
      throw settle(error, mutation, signal);
    }
  }

  function settle(error: unknown, mutation: boolean, signal: AbortSignal): CommanderError {
    const failure = error instanceof CommanderError ? error : new CommanderError("connection_failed", "The connection to the server failed", true);
    if (signal.aborted && failure.code !== "cancelled") return cancelled();
    // A refusal made before anything was sent (certificate, redirect) is definite; a dropped connection is not.
    if (mutation && failure.code === "connection_failed" && failure.retryable) return new CommanderError("outcome_unknown", "The outcome of the write is unknown");
    return failure;
  }

  const refusal = davRefusal;

  const ok = (status: number) => status >= 200 && status < 300;
  /** The answer is not read: the status is all that counts. */
  function finish(reply: DavReply): number {
    discard(reply);
    return reply.status;
  }

  const here = (path: ResourcePath, collection = false) => urlPathOf(root, path, collection);
  const dirBytes = (path: ResourcePath): Buffer[] => [...rootParts, ...path.segments.map(nameBytes)];
  const absolute = (path: ResourcePath) => `https://${transportNow?.authority ?? `${config.host}:${config.port}`}${here(path)}`;
  const rootName: NameSegment = { t: rootParts.length > 0 ? rootParts.at(-1)!.toString("utf8").replace(/[/\0]/g, "_") || "dav" : "dav" };

  /** The ETag as the server wrote it, of any strength: only for `If` conditions, never a proof of identity. */
  const rawTags = new WeakMap<Entry, string>();
  const tagOf = (entry: Entry | null): string | null => (entry ? rawTags.get(entry) ?? null : null);
  /** Two ETags prove the same bytes only when both are strong and identical; weak is never equal to strong, nor to weak. */
  const sameStrongTag = (a: string | null, b: string | null) => isStrongTag(a) && isStrongTag(b) && a === b;

  function entryOf(name: NameSegment, item: DavItem): Entry {
    const { props } = item;
    const hidden = "t" in name && name.t.startsWith(".");
    if (props.collection) {
      return { name, kind: "dir", size: "0", mtimeNs: null, mtimePrecision: "unknown", mode: null, linkTarget: null, hidden };
    }
    const tag = props.etag !== null && props.etag.length > 0 && props.etag.length <= 200 ? props.etag : null;
    // Only a strong validator is a version. A weak one (Apache's W/"…") says "equivalent", not "the same bytes".
    const strong = tag !== null && !tag.startsWith("W/");
    const kept = boundTime(props.mtimeNs, tag);
    const modified = props.modified === null ? Number.NaN : Date.parse(props.modified);
    const listed = Number.isFinite(modified) ? nsOf(modified) : null;
    const isFile = props.length !== null && /^(0|[1-9]\d{0,19})$/.test(props.length);
    // Without a strong validator nothing proves that the same size and the same second are the same file: the time proves
    // nothing, unless it is the time Commander itself bound to this very ETag.
    const entry: Entry = {
      name, kind: isFile ? "file" : "other", size: isFile ? props.length! : "0",
      mtimeNs: kept ?? listed, mtimePrecision: kept !== null ? "ns" : listed === null ? "unknown" : strong ? "s" : "unknown",
      mode: null, linkTarget: null, hidden,
      ...(strong ? { version: tag! } : {}),
    };
    if (tag !== null) rawTags.set(entry, tag);
    return entry;
  }

  async function propfind(path: ResourcePath, depth: "0" | "1", signal: AbortSignal): Promise<DavItem[] | null> {
    const reply = await call(signal, false, {
      method: "PROPFIND", path: here(path), headers: { depth, "content-type": 'application/xml; charset="utf-8"' }, body: Buffer.from(PROPFIND_BODY),
    });
    if (reply.status === 404) { discard(reply); return null; }
    if (reply.status !== 207) { discard(reply); throw refusal(reply.status); }
    return parseMultistatus((await readBody(reply, LISTING_MAX)).toString("utf8"));
  }

  /** The byte segments of an href; an href that names another server is a refused answer, never an entry of this one. */
  function partsOf(item: DavItem): Buffer[] | null {
    const origin = hrefOrigin(item.href);
    if (origin !== null && (origin.scheme !== "https" || origin.host !== config.host.replace(/^\[|\]$/g, "").toLowerCase() || (origin.port ?? 443) !== config.port)) {
      throw new CommanderError("internal", "The answer names another server");
    }
    return decodeHref(item.href);
  }

  function selfOf(items: DavItem[], path: ResourcePath): DavItem | null {
    const want = dirBytes(path);
    for (const item of items) {
      const parts = partsOf(item);
      if (parts !== null && parts.length === want.length && parts.every((part, index) => part.equals(want[index]))) return item;
    }
    return null;
  }

  /** The entry at the path, from the answer that names exactly this path; an answer that names anything else is refused. */
  async function look(path: ResourcePath, signal: AbortSignal): Promise<Entry | null> {
    const items = await propfind(path, "0", signal);
    if (items === null) return null;
    const item = selfOf(items, path);
    if (!item) throw new CommanderError("internal", "The answer does not describe the requested entry");
    return entryOf(path.segments.at(-1) ?? rootName, item);
  }

  /**
   * Does this path hold the reservation of a session? Its dead property `secret` carries the session's random secret and the file
   * is empty. The answer is ONE response: the secret, the size and the ETag in it belong to the same version, so a strong tag
   * from it is a tag of the reservation. (A server without dead properties cannot prove a reservation.)
   */
  async function reservationOf(path: ResourcePath, secret: string, signal: AbortSignal): Promise<{ ours: boolean; tag: string | null; present: boolean }> {
    const items = await propfind(path, "0", signal);
    if (items === null) return { ours: false, tag: null, present: false };
    const item = selfOf(items, path);
    if (!item) throw new CommanderError("internal", "The answer does not describe the requested entry");
    const entry = entryOf(path.segments.at(-1) ?? rootName, item);
    return { ours: entry.kind === "file" && entry.size === "0" && item.props.secret === secret, tag: tagOf(entry), present: true };
  }

  async function listAll(path: ResourcePath, signal: AbortSignal): Promise<{ name: Buffer; entry: Entry }[]> {
    const items = await propfind(path, "1", signal);
    if (items === null) throw new CommanderError("not_found", "Directory not found");
    const self = selfOf(items, path);
    if (!self) throw new CommanderError("internal", "The answer does not describe the requested entry");
    if (!self.props.collection) throw new CommanderError("not_a_directory", "Not a directory");
    const directory = dirBytes(path);
    const rows = new Map<string, { name: Buffer; entry: Entry }>();
    for (const item of items) {
      const parts = partsOf(item);
      if (parts === null) continue;
      const name = childName(parts, directory);
      if (name === null) continue;
      const bytes = nameBytes(name);
      rows.set(bytes.toString("base64"), { name: bytes, entry: entryOf(name, item) });
    }
    return [...rows.values()].sort((a, b) => compare(a.name, b.name));
  }

  async function listPage(path: ResourcePath, cursor: string | null, limit: number, signal: AbortSignal): Promise<ListPage> {
    const all = await listAll(path, signal);
    // The cursor is the last name given: the next page starts after it, so an entry written meanwhile cannot shift the rest.
    const after = cursor === null ? null : Buffer.from(cursor, "base64");
    const rest = after === null ? all : all.filter((row) => compare(row.name, after) > 0);
    const page = rest.slice(0, limit);
    return { entries: page.map((row) => row.entry), cursor: rest.length > page.length && page.length > 0 ? page.at(-1)!.name.toString("base64") : null };
  }

  function requireWrite(capability: Capability): WriteAccess {
    const granted = access();
    if (!granted.write) throw new CommanderError("unsupported", `The endpoint does not support ${capability}`, false, `capability_${capability}` as never);
    return granted;
  }

  const tagged = (path: ResourcePath, etag: string) => `<${absolute(path)}> ([${etag}])`;

  /** A dead property of the provider's own, set only conditionally: `tag` is the strong tag of the file it is set on. */
  async function setProperty(path: ResourcePath, name: string, value: string, signal: AbortSignal, tag: string): Promise<boolean> {
    const body = `<?xml version="1.0" encoding="utf-8"?><d:propertyupdate xmlns:d="DAV:" xmlns:c="${PROP_NS}"><d:set><d:prop><c:${name}>${xmlEscape(value)}</c:${name}></d:prop></d:set></d:propertyupdate>`;
    try {
      const reply = await call(signal, false, {
        method: "PROPPATCH", path: here(path), headers: { "content-type": 'application/xml; charset="utf-8"', if: tagged(path, tag) }, body: Buffer.from(body),
      });
      if (reply.status !== 207) { discard(reply); return false; }
      const text = (await readBody(reply, 1024 * 1024)).toString("utf8");
      const statuses = [...text.matchAll(/HTTP\/1\.[01]\s+(\d{3})/g)].map((match) => Number(match[1]));
      return statuses.length > 0 && statuses.every((status) => status >= 200 && status < 300);
    } catch (error) {
      if (error instanceof CommanderError && error.code === "cancelled") throw error;
      return false;
    }
  }

  /**
   * One PROPPATCH, conditional on the strong tag that proved the temp ours, before the MOVE: it binds the time of the source to
   * that version (the property travels with the file), and it removes the reservation's secret, which would otherwise be moved
   * onto the published file. A failure blocks nothing (the file is published without the time, or with the secret left on it).
   */
  async function updateProperties(path: ResourcePath, tag: string, change: { time: string | null; removeSecret: boolean }, signal: AbortSignal): Promise<boolean> {
    const set = change.time === null ? "" : `<d:set><d:prop><c:mtime-ns>${xmlEscape(bindTime(change.time, tag))}</c:mtime-ns></d:prop></d:set>`;
    const remove = change.removeSecret ? "<d:remove><d:prop><c:secret/></d:prop></d:remove>" : "";
    if (set === "" && remove === "") return true;
    const body = `<?xml version="1.0" encoding="utf-8"?><d:propertyupdate xmlns:d="DAV:" xmlns:c="${PROP_NS}">${set}${remove}</d:propertyupdate>`;
    try {
      const reply = await call(signal, false, {
        method: "PROPPATCH", path: here(path), headers: { "content-type": 'application/xml; charset="utf-8"', if: tagged(path, tag) }, body: Buffer.from(body),
      });
      if (reply.status !== 207) { discard(reply); return false; }
      const text = (await readBody(reply, 1024 * 1024)).toString("utf8");
      const statuses = [...text.matchAll(/HTTP\/1\.[01]\s+(\d{3})/g)].map((match) => Number(match[1]));
      return statuses.length > 0 && statuses.every((status) => status >= 200 && status < 300);
    } catch (error) {
      if (error instanceof CommanderError && error.code === "cancelled") throw error;
      return false;
    }
  }

  /**
   * DELETE of a file whose ownership was just proven, conditional on the STRONG ETag of the answer that proved it. Only where the
   * owner's probe proved that DELETE honours a condition; elsewhere nothing is sent: a file swapped for a directory between the
   * proof and the DELETE would be removed with its whole tree. Returns whether the file was removed.
   */
  async function deleteProven(path: ResourcePath, tag: string | null, signal: AbortSignal): Promise<boolean> {
    if (access().conditionalDelete !== true || !isStrongTag(tag)) return false;
    const reply = await call(signal, true, { method: "DELETE", path: here(path), headers: { if: tagged(path, tag) } });
    const status = finish(reply);
    if (status === 412) throw new CommanderError("changed_since_plan", "The file changed");
    if (!ok(status) && status !== 404) throw refusal(status);
    return true;
  }

  /**
   * What a path serves: its SHA-256 and size, read as a stream and never held, with the ETag of THAT answer. A body longer than
   * `limit` is not what was looked for. The tag of the answer that proved the body is the only validator a condition may use.
   */
  async function readProof(path: ResourcePath, limit: bigint, signal: AbortSignal): Promise<{ sha256: string; size: bigint; tag: string | null } | null> {
    const reply = await call(signal, false, { method: "GET", path: here(path) });
    if (reply.status !== 200) { discard(reply); return null; }
    const served = reply.headers["etag"];
    const hash = createHash("sha256");
    let total = 0n;
    try {
      for await (const chunk of reply.body) {
        total += BigInt((chunk as Buffer).length);
        if (total > limit) { reply.body.destroy(); return null; }
        hash.update(chunk as Buffer);
      }
    } catch {
      throw reply.signal.aborted ? cancelled() : new CommanderError("connection_failed", "The connection to the server failed", true);
    }
    if (reply.signal.aborted) throw cancelled();
    return { sha256: hash.digest("hex"), size: total, tag: typeof served === "string" ? served : null };
  }

  const sleep = (milliseconds: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener("abort", () => { clearTimeout(timer); reject(cancelled()); }, { once: true });
  });
  // Learned from the server: its ETag is weak for a moment after a change (Apache: one second). Proofs then wait that long.
  let weakFreshSeen = false;

  async function openWrite(
    target: ResourcePath, opts: { tempName: NameSegment; size?: string; mtimeNs?: string | null }, signal: AbortSignal,
  ): Promise<TempWriteSession> {
    if (shutDown) throw unavailable();
    const mode = requireWrite("write");
    // The check window is the owner's choice: without a probe that proved every condition a write is refused before any request.
    // Atomic mode sends the proven conditions on the content PUT and on the MOVE, each by a strong ETag that an answer proved;
    // window mode sends none of them.
    const atomic = !mode.window;
    const dir = parent(target);
    if (dir === null || target.segments.length === 0) throw new CommanderError("invalid_path", "Invalid resource path");
    const tempPath = join(dir, opts.tempName);
    const size = opts.size === undefined ? null : BigInt(opts.size);
    const requested = opts.mtimeNs !== undefined && opts.mtimeNs !== null && DIGITS.test(opts.mtimeNs) ? opts.mtimeNs : null;
    const seconds = requested === null ? null : (BigInt(requested) / 1_000_000_000n).toString();
    const timeHeader: Record<string, string> = seconds === null ? {} : { "x-oc-mtime": seconds };

    // The temp name is reserved atomically, and the reservation carries a secret of this session (32 random bytes, as a dead
    // property of the empty file): the file that holds it, empty, with a strong ETag in the very same PROPFIND answer, is the
    // reservation, and a tag so obtained is a tag of the reservation. A look followed by a PUT would leave a gap in which another
    // writer's file is overwritten; instead the empty file is written under a random name nobody can hold (If-None-Match: * too),
    // given the secret, and MOVEd to the temp name with Overwrite: F, which the server itself refuses when the name is taken.
    const secret = randomBytes(32).toString("hex");
    const stagePath = join(dir, { t: `.commander-stage-${randomBytes(16).toString("hex")}` });
    const staging = await call(signal, true, { method: "PUT", path: here(stagePath), headers: { "content-type": "application/octet-stream", "if-none-match": "*" }, body: new Uint8Array() });
    const stageStatus = finish(staging);
    if (stageStatus !== 201) throw ok(stageStatus) ? new CommanderError("internal", "The staging name was taken") : refusal(stageStatus);
    // The secret is needed where something is proven by it: always in the atomic mode (which the probe granted only for a server
    // whose dead properties round-trip), and in the check window only where a conditional DELETE could use the proof. The PROPPATCH
    // names the strong tag of the staging PUT's answer when the server gives one; the name is random, nobody else holds it.
    const useSecret = atomic || access().conditionalDelete === true;
    const stagedTag = staging.headers["etag"];
    // The strong tag of the staging file: the PUT's answer, or, where the server gives none (Apache: no ETag, or a weak one for the
    // first second), the PROPFIND of the empty file after a wait. The name is a random 128-bit token, so only a co-writer with write
    // access to the directory could swap it in the gap between the PUT and the PROPFIND (the accepted threat model, ADR 0003 §10).
    // No strong tag at all: nothing more is sent (no PROPPATCH, no MOVE), the staging file stays and is named.
    let stagedStrong: string | null = isStrongTag(typeof stagedTag === "string" ? stagedTag : null) ? stagedTag as string : null;
    if (atomic && useSecret && stagedStrong === null) {
      for (let attempt = 0; attempt < STRONG_TRIES && stagedStrong === null; attempt++) {
        if (attempt > 0 || weakFreshSeen) await sleep(attempt === 0 ? SETTLE_MS : STRONG_WAIT_MS, signal);
        const seen = await look(stagePath, signal);
        if (seen === null || seen.kind !== "file" || seen.size !== "0") break;
        const tag = tagOf(seen);
        if (isStrongTag(tag)) stagedStrong = tag;
      }
      if (stagedStrong === null) throw new CommanderError("outcome_unknown", `The staging file ${displayPath(stagePath)} was left: the server gave no strong tag for it`);
    }
    // The secret is never set without a strong tag to condition the PROPPATCH on (in the check window the tag comes from the PUT alone).
    const secretSet = useSecret && stagedStrong !== null && await setProperty(stagePath, "secret", secret, signal, stagedStrong);
    // Without the secret the atomic mode proves nothing: the reservation MOVE is not sent, the staging file stays and is named.
    if (atomic && !secretSet) {
      throw new CommanderError("outcome_unknown", `The staging file ${displayPath(stagePath)} was left: the server did not keep the reservation's secret`);
    }
    let reserved = false;
    try {
      const moved = await call(signal, true, { method: "MOVE", path: here(stagePath), headers: { destination: absolute(tempPath), overwrite: "F" } });
      const status = finish(moved);
      if (status === 412) throw new CommanderError("already_exists", "The temporary file exists");
      if (!ok(status)) throw refusal(status);
      reserved = true;
    } finally {
      if (!reserved) {
        // The staging file is ours if it holds the secret; it goes by the strong ETag of the answer that showed that, where a
        // conditional DELETE was proven. Otherwise it stays (its name begins `.commander-stage-`).
        const proof = await reservationOf(stagePath, secret, AbortSignal.timeout(15_000)).catch(() => null);
        if (proof !== null && proof.ours) await deleteProven(stagePath, proof.tag, AbortSignal.timeout(15_000)).catch(() => false);
      }
    }

    let stream: DavStream | null = null;
    let written = 0n;
    let closed = false;
    let broken: CommanderError | null = null;
    let contentStarted = false;
    // The ETag of the answer to our content PUT (it describes the resource right after our write), and when that PUT ended.
    let putTag: string | null = null;
    let putEndedAt = 0;
    const hash = createHash("sha256");

    const fail = (error: unknown): never => {
      broken = settle(error, true, signal);
      throw broken;
    };

    /**
     * Atomic mode: the strong ETag of the reservation, taken from the PROPFIND answer that shows the session's secret. A weak tag is
     * read again after a moment; a server that never gives a strong one cannot be written to atomically.
     */
    async function reservationTag(inSignal: AbortSignal): Promise<string> {
      if (!secretSet) throw new CommanderError("unsupported", "The endpoint does not support write", false, "capability_write");
      for (let attempt = 0; attempt < STRONG_TRIES; attempt++) {
        const proof = await reservationOf(tempPath, secret, inSignal);
        if (!proof.ours) throw new CommanderError("changed_since_plan", "The temporary file was replaced");
        if (isStrongTag(proof.tag)) return proof.tag;
        weakFreshSeen = true;
        await sleep(STRONG_WAIT_MS, inSignal);
      }
      throw new CommanderError("unsupported", "The endpoint does not support write", false, "capability_write");
    }

    async function startContent(inSignal: AbortSignal): Promise<DavStream> {
      const live = await transport(inSignal);
      const condition: Record<string, string> = atomic ? { if: tagged(tempPath, await reservationTag(inSignal)) } : {};
      contentStarted = true;
      return live.stream({
        method: "PUT", path: here(tempPath), signal: inSignal,
        headers: { "content-type": "application/octet-stream", ...timeHeader, ...(size === null ? {} : { "content-length": size.toString() }), ...condition },
      });
    }

    const session: TempWriteSession = {
      kind: "temp",
      tempPath,
      async write(offset, bytes, writeSignal) {
        if (closed) throw new CommanderError("internal", "The write session is closed");
        if (broken) throw broken;
        if (writeSignal.aborted) throw cancelled();
        if (offset !== written) throw new CommanderError("invalid_path", "Writes must arrive in order without gaps");
        if (bytes.length === 0) return;
        if (size !== null && written + BigInt(bytes.length) > size) throw new CommanderError("internal", "More bytes than the announced size");
        try {
          stream ??= await startContent(writeSignal);
          await stream.write(bytes);
        } catch (error) {
          fail(error);
        }
        hash.update(bytes);
        written += BigInt(bytes.length);
      },
      async commit(commitOpts, commitSignal) {
        if (closed) throw new CommanderError("internal", "The write session is closed");
        if (broken) throw broken;
        const granted = requireWrite("write");
        if (commitOpts.replace && !granted.atomicReplace) {
          throw new CommanderError("unsupported", "The endpoint does not support atomicReplace", false, "capability_atomicReplace");
        }
        if (size !== null && written !== size) throw new CommanderError("internal", "The bytes written differ from the announced size");
        // The content is in place only when the server has answered the PUT; an empty file is written by a PUT of its own, because
        // until then the temp holds the reservation's secret.
        try {
          if (stream !== null) {
            const reply = await stream.end();
            const status = finish(reply);
            stream = null;
            // 412: the reservation was replaced before the content arrived (atomic mode's condition); nothing was written.
            if (status === 412) throw new CommanderError("changed_since_plan", "The temporary file changed");
            if (!ok(status)) throw refusal(status);
            const served = reply.headers["etag"];
            putTag = typeof served === "string" ? served : null;
          } else {
            const condition: Record<string, string> = atomic ? { if: tagged(tempPath, await reservationTag(commitSignal)) } : {};
            contentStarted = true;
            const reply = await call(commitSignal, true, { method: "PUT", path: here(tempPath), headers: { "content-type": "application/octet-stream", ...timeHeader, ...condition }, body: new Uint8Array() });
            const status = finish(reply);
            if (status === 412) throw new CommanderError("changed_since_plan", "The temporary file changed");
            if (!ok(status)) throw refusal(status);
            const served = reply.headers["etag"];
            putTag = typeof served === "string" ? served : null;
          }
        } catch (error) {
          fail(error);
        }
        putEndedAt = Date.now();

        // Proof that what stands at the temp name is this write, and the strong tag that proves it. The answer to our own PUT
        // proves it when it carried a strong tag and the resource still has it; otherwise a GET whose body hashes to what was
        // written does, and its tag is the one used. An empty file cannot be proven by its body: only the PUT's answer can.
        let sourceTag: string | null = null;
        try {
          const now = isStrongTag(putTag) ? await look(tempPath, commitSignal) : null;
          if (isStrongTag(putTag) && now !== null && now.kind === "file" && BigInt(now.size) === written && tagOf(now) === putTag) {
            // The tag of our PUT's answer is still the resource's.
            sourceTag = putTag;
          } else if (written > 0n) {
            // No tag of the PUT, or the server changed it after the upload (rclone sets the time afterwards): the body decides.
            if (atomic && weakFreshSeen) await sleep(Math.max(0, putEndedAt + SETTLE_MS - Date.now()), commitSignal);
            for (let attempt = 0; attempt < (atomic ? STRONG_TRIES : 1); attempt++) {
              const proof = await readProof(tempPath, written, commitSignal);
              if (proof === null || proof.size !== written || proof.sha256 !== hash.copy().digest("hex")) {
                throw new CommanderError("outcome_unknown", "The temporary file is not the one that was written");
              }
              if (isStrongTag(proof.tag)) { sourceTag = proof.tag; break; }
              weakFreshSeen = true;
              if (atomic) await sleep(STRONG_WAIT_MS, commitSignal);
            }
          } else if (atomic) {
            // Empty file: its body proves nothing. The reservation's secret does, in the same answer as the strong tag; the PUT that
            // emptied it was conditional on the reservation, so it is still the reservation's file.
            if (weakFreshSeen) await sleep(Math.max(0, putEndedAt + SETTLE_MS - Date.now()), commitSignal);
            for (let attempt = 0; attempt < STRONG_TRIES && sourceTag === null; attempt++) {
              const proof = await reservationOf(tempPath, secret, commitSignal);
              if (!proof.ours) throw new CommanderError("outcome_unknown", "The temporary file is not the one that was written");
              if (isStrongTag(proof.tag)) sourceTag = proof.tag;
              else { weakFreshSeen = true; await sleep(STRONG_WAIT_MS, commitSignal); }
            }
          } else {
            // Check window, empty file: the owner accepted the window; the file must at least be empty.
            const now = await look(tempPath, commitSignal);
            if (now === null || now.kind !== "file" || now.size !== "0") throw new CommanderError("outcome_unknown", "The temporary file is not the one that was written");
          }
        } catch (error) {
          throw error instanceof CommanderError ? error : settle(error, true, commitSignal);
        }
        if (atomic && sourceTag === null) throw new CommanderError("unsupported", "The endpoint does not support write", false, "capability_write");

        // The time of the source goes onto the temp before it is published, so the target has it at once, and the reservation's
        // secret comes off, so the published file does not carry it. One PROPPATCH, conditional on the proven strong tag, never
        // repeated on the target (an ETag that changed there proves nothing); if it fails the file is published all the same.
        if (sourceTag !== null) await updateProperties(tempPath, sourceTag, { time: requested, removeSecret: secretSet }, commitSignal);

        // Atomic mode: the MOVE is conditional on the source's proven tag, and for a replacement on the destination's planned one.
        const sourceCondition = atomic ? [tagged(tempPath, sourceTag!)] : [];
        let condition: Record<string, string> = { overwrite: "F", ...(sourceCondition.length > 0 ? { if: sourceCondition.join(" ") } : {}) };
        if (commitOpts.replace) {
          const present = await look(target, commitSignal);
          if (present === null) {
            if (commitOpts.expectTarget !== null) throw new CommanderError("changed_since_plan", "The target changed");
          } else {
            if (present.kind !== "file") throw new CommanderError("changed_since_plan", "The target changed");
            const expected = commitOpts.expectTarget;
            // A plan that carries the planned content's hash and no version is proven by that hash below (a listing has no hash to compare).
            // The runner's proof says whether the observed state is proven against the PLAN: "none" means only size and time agreed,
            // so a fresh version in `expected` proves nothing about the planned file; the hash of the planned content decides, or refusal.
            // "none": the observed state agreed with the plan in size and time only, and a hash observed at execution only confirms
            // itself, so there is no way to prove the planned file: refused before the MOVE. Without a proof (a caller that does not
            // say) a plan without a version is proven by the hash it carries.
            // A caller that does not say how the target was proven is taken as "none": a replacement needs an explicit "version" or "sha".
            if (expected !== null && (commitOpts.expectTargetProof ?? "none") === "none") throw new CommanderError("changed_since_plan", "The target cannot be proven to be the planned file");
            const unproven = expected !== null && expected.version === undefined;
            const byHash = unproven && expected.sha256 !== undefined;
            if (expected !== null && !byHash && !identityProven(present, expected)) throw new CommanderError("changed_since_plan", "The target changed");
            let presentTag: string | null;
            if (expected === null) {
              // No expectation (null): the target was absent when planned and a file stands there now only because the owner's policy
              // allowed replacing it; the strong tag seen now is the version held.
              presentTag = tagOf(present);
            } else if (!unproven && expected.version !== undefined) {
              presentTag = expected.version;
            } else {
              // A plan without a version: size and time are no proof (proof.ts). The planned content's SHA-256 and a strong tag of the
              // SAME GET are, or the replacement is refused before the MOVE.
              if (expected.sha256 === undefined) throw new CommanderError("changed_since_plan", "The target cannot be proven to be the planned file");
              const proof = await readProof(target, BigInt(expected.size), commitSignal);
              if (proof === null || proof.sha256 !== expected.sha256 || proof.size !== BigInt(expected.size)) throw new CommanderError("changed_since_plan", "The target changed");
              presentTag = proof.tag;
            }
            if (!isStrongTag(presentTag)) throw new CommanderError("unsupported", "The endpoint does not support atomicReplace", false, "capability_atomicReplace");
            condition = { overwrite: "T", if: [...sourceCondition, tagged(target, presentTag)].join(" ") };
          }
        }
        const reply = await call(commitSignal, true, { method: "MOVE", path: here(tempPath), headers: { destination: absolute(target), ...condition } });
        const status = finish(reply);
        if (status === 412) {
          if (commitOpts.replace) throw new CommanderError("changed_since_plan", "The target changed");
          // A refused create is "the name is taken", unless the name is free: then the condition on the temp failed (it changed).
          const taken = await look(target, commitSignal).then((found) => found !== null, () => true);
          throw taken ? new CommanderError("already_exists", "The target exists") : new CommanderError("changed_since_plan", "The temporary file changed");
        }
        if (!ok(status)) throw refusal(status);
        closed = true;

        // The publication is done; a failure to read it back leaves its outcome to the caller's check.
        let published: Entry | null;
        try {
          published = await look(target, commitSignal);
        } catch {
          throw new CommanderError("outcome_unknown", "The write was published but could not be read back");
        }
        if (published === null) throw new CommanderError("outcome_unknown", "The write was published but could not be read back");
        return entryFingerprint(published);
      },
      async abort() {
        if (closed) return;
        closed = true;
        const abortSignal = AbortSignal.timeout(15_000);
        // A body that was sent has been answered (or will be): the answer carries the version this write produced. If the
        // connection is broken the content PUT may or may not have been applied.
        if (stream !== null && !broken) {
          try {
            const reply = await stream.end();
            discard(reply);
            const served = reply.headers["etag"];
            if (ok(reply.status)) putTag = typeof served === "string" ? served : null;
            putEndedAt = Date.now();
          } catch {
            // Unknown: judged below by what stands at the temp name.
          }
        }
        stream?.destroy();
        stream = null;
        // Only a file proven to be this session's is removed, by the strong ETag of the answer that proved it: before any content
        // it holds the session's secret; afterwards it holds exactly what was written. A look that fails, or a file that is not
        // provably ours, removes nothing: the temp is left and the abort says so with its path.
        let tag: string | null = null;
        try {
          // A weak tag is read again after a moment (the server's weak window), a few times at most; only a strong tag is used.
          for (let attempt = 0; attempt < STRONG_TRIES && !isStrongTag(tag); attempt++) {
            if (attempt > 0) await sleep(STRONG_WAIT_MS, abortSignal);
            tag = null;
            if (written > 0n) {
              const proof = await readProof(tempPath, written, abortSignal);
              if (proof !== null && proof.size === written && proof.sha256 === hash.copy().digest("hex")) tag = proof.tag;
            }
            if (tag === null) {
              // Never written (or the content PUT never replaced the reservation): the secret shows it, with a tag of the same answer.
              const proof = await reservationOf(tempPath, secret, abortSignal);
              if (!proof.present) return;
              if (proof.ours) tag = proof.tag;
            }
            if (tag === null) break;
          }
        } catch {
          tag = null;
        }
        if (tag === null || !await deleteProven(tempPath, tag, abortSignal).catch(() => false)) {
          throw new CommanderError("outcome_unknown", `The temporary file ${displayPath(tempPath)} was left: it could not be proven this write's, or this server cannot remove it safely`);
        }
      },
    };
    return session;
  }

  const provider: WebdavProvider = {
    endpoint,
    writeKind: "temp",
    // A stable fact of the owner's probe (the server keeps a copy's time), never what the last commit happened to show.
    get keepsCopyTime(): boolean { return access().keepsTime === true; },
    get capabilities(): ReadonlySet<Capability> {
      const granted = access();
      const set = new Set<Capability>(["list", "stat", "read", "seek"]);
      if (granted.write) for (const capability of ["write", "mkdir", "rename"] as const) set.add(capability);
      // DELETE is recursive and a file can be swapped for a directory between the look and the request: a file is removed only
      // where the owner's probe proved that the server honours a condition on DELETE.
      if (granted.write && granted.conditionalDelete === true) set.add("remove");
      if (granted.write && granted.atomicReplace) set.add("atomicReplace");
      return set;
    },

    list: (path, opts, signal) => listPage(path, opts.cursor, opts.limit, signal),

    async stat(path, signal) {
      return look(path, signal);
    },

    async read(path, offset, length, expect, signal) {
      if (path.segments.length === 0) throw new CommanderError("is_a_directory", "Not a file");
      // A planned version (an ETag) is checked on the answer itself: the ranged GET carries it as If-Match where the server honours
      // that, and the ETag of the answer must be the planned one before one byte of the body is read. That costs no extra request
      // per chunk. Without a planned version the entry is looked up first (size and time), and a name must be a file.
      let etag: string | undefined = expect?.version;
      const planned = etag !== undefined;
      if (!planned && (expect !== null || length > 0)) {
        const current = await look(path, signal);
        if (expect !== null) {
          // Reading destroys nothing: where the server gives no strong validator, equal size and time (proof.ts `matches`) stand for
          // "the file I planned"; writes and removals ask for more (`identityProven`).
          if (current === null || current.kind !== "file" || !matches(current, expect)) throw new CommanderError("changed_since_plan", "The file changed");
        } else if (current === null) throw new CommanderError("not_found", "Not found");
        else if (current.kind === "dir") throw new CommanderError("is_a_directory", "Not a file");
        else if (current.kind !== "file") throw new CommanderError("unsupported", "Not a regular file");
        etag = current.version;
      }
      if (length === 0) return new Uint8Array();
      if (length > READ_CHUNK_MAX) throw new CommanderError("limit_exceeded", "The read is too large");
      const reply = await call(signal, false, {
        method: "GET", path: here(path),
        // If-Match compares strongly: a weak ETag (Apache's W/"…") would be refused for a file that did not change.
        headers: { range: `bytes=${offset}-${offset + BigInt(length) - 1n}`, ...(etag && !etag.startsWith("W/") ? { "if-match": etag } : {}) },
      });
      if (reply.status === 416) { discard(reply); return new Uint8Array(); }
      if (reply.status === 412 || (planned && reply.status === 404)) { discard(reply); throw new CommanderError("changed_since_plan", "The file changed"); }
      if (reply.status !== 200 && reply.status !== 206) { discard(reply); throw refusal(reply.status); }
      const servedTag = reply.headers["etag"];
      if (planned && typeof servedTag === "string" && servedTag !== etag) { reply.body.destroy(); throw new CommanderError("changed_since_plan", "The file changed"); }
      const refuseBody = (message: string): never => { reply.body.destroy(); throw new CommanderError("internal", message); };
      const range = reply.headers["content-range"];
      if (reply.status === 200) {
        // A whole-file answer is not a ranged one: only offset 0 can use its start.
        if (offset > 0n) refuseBody("The server ignored the requested range");
      } else {
        const match = typeof range === "string" ? /^bytes (\d+)-(\d+)\/(?:\d+|\*)$/.exec(range) : null;
        if (!match) refuseBody("The server answered with an unreadable range");
        const first = BigInt(match![1]);
        if (first !== offset || BigInt(match![2]) - first + 1n > BigInt(length)) refuseBody("The server answered with another part than requested");
      }
      // A whole-file answer (offset 0) is read only as far as asked, the rest is dropped; a ranged one must not exceed its range.
      const bytes = reply.status === 200 ? await readHead(reply, length) : await readBody(reply, length);
      if (reply.status === 206) {
        const last = BigInt(/-(\d+)\//.exec(range as string)![1]);
        if (BigInt(bytes.length) !== last - offset + 1n) throw new CommanderError("internal", "The server answered with another length than its range");
      }
      // A server that sent no ETag with the answer cannot vouch for the bytes: the version is looked up now and must still be the planned one.
      if (planned && typeof servedTag !== "string") {
        const after = await look(path, signal);
        if (after === null || after.version === undefined || after.version !== etag) throw new CommanderError("changed_since_plan", "The file changed");
      }
      return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
    },

    openWrite,

    async mkdir(path, signal) {
      requireWrite("mkdir");
      if (path.segments.length === 0) throw new CommanderError("already_exists", "The directory exists");
      const reply = await call(signal, true, { method: "MKCOL", path: here(path) });
      const status = finish(reply);
      if (status === 405) throw new CommanderError("already_exists", "The entry exists");
      if (!ok(status)) throw refusal(status);
    },

    async rename(from, to, opts, signal) {
      const granted = requireWrite("rename");
      if (from.segments.length === 0 || to.segments.length === 0) throw new CommanderError("permission_denied", "Cannot rename the root");
      // Atomic mode: the MOVE is conditional on the source's version (a file; a collection has no ETag). The check window sends none.
      // A file without a strong tag cannot be named by a condition: the rename is refused before any MOVE (a collection has no tag).
      const fromEntry = granted.window ? null : await look(from, signal);
      if (!granted.window) {
        // Atomic: the source must be there and be a file or a collection; only a confirmed collection goes without a condition.
        if (fromEntry === null) throw new CommanderError("not_found", "Not found");
        if (fromEntry.kind !== "file" && fromEntry.kind !== "dir") throw new CommanderError("unsupported", "The endpoint does not support write", false, "capability_write");
      }
      const fromTag = tagOf(fromEntry);
      if (fromEntry?.kind === "file" && !isStrongTag(fromTag)) throw new CommanderError("unsupported", "The endpoint does not support write", false, "capability_write");
      const sourceCondition = fromEntry?.kind === "file" && isStrongTag(fromTag) ? [tagged(from, fromTag)] : [];
      let condition: Record<string, string> = { overwrite: "F", ...(sourceCondition.length > 0 ? { if: sourceCondition.join(" ") } : {}) };
      if (opts.replace) {
        if (!granted.atomicReplace) throw new CommanderError("unsupported", "The endpoint does not support atomicReplace", false, "capability_atomicReplace");
        const present = await look(to, signal);
        if (present === null) {
          if (opts.expectTarget !== undefined && opts.expectTarget !== "absent") throw new CommanderError("changed_since_plan", "The target changed");
        } else {
          if (opts.expectTarget === "absent") throw new CommanderError("changed_since_plan", "The target changed");
          if (opts.expectTarget !== undefined && !identityProven(present, opts.expectTarget)) throw new CommanderError("changed_since_plan", "The target changed");
          // Only size and time agreed with the plan: a rename has no content to hash, so the target is not proven to be the planned one.
          if (opts.expectTarget !== undefined && (opts.expectTargetProof ?? "none") === "none") throw new CommanderError("changed_since_plan", "The target cannot be proven to be the planned file");
          const presentTag = tagOf(present);
          if (!isStrongTag(presentTag)) throw new CommanderError("unsupported", "The endpoint does not support atomicReplace", false, "capability_atomicReplace");
          condition = { overwrite: "T", if: [...sourceCondition, tagged(to, presentTag)].join(" ") };
        }
      } else if (opts.expectTarget !== undefined && opts.expectTarget !== "absent") {
        throw new CommanderError("changed_since_plan", "The target changed");
      }
      const reply = await call(signal, true, { method: "MOVE", path: here(from), headers: { destination: absolute(to), ...condition } });
      const status = finish(reply);
      if (status === 412) throw opts.replace ? new CommanderError("changed_since_plan", "The target changed") : new CommanderError("already_exists", "The target exists");
      if (!ok(status)) throw refusal(status);
    },

    async remove(path, opts, signal) {
      const granted = requireWrite("remove");
      if (opts.kind === "dir") {
        // DELETE of a collection is recursive on every server measured: not one request is sent for it.
        throw new CommanderError("unsupported", "The endpoint does not remove directories", false, "capability_remove");
      }
      if (path.segments.length === 0) throw new CommanderError("permission_denied", "Cannot remove the root");
      // Without a proven conditional DELETE nothing is sent, for any name.
      if (granted.conditionalDelete !== true) throw new CommanderError("unsupported", "The endpoint does not support conditional removal", false, "capability_remove");
      const found = await look(path, signal);
      if (found === null) throw new CommanderError(opts.expect ? "changed_since_plan" : "not_found", opts.expect ? "The file changed" : "Not found");
      // What is there now must still be a file: DELETE of a collection that took the name would remove its whole tree.
      if (found.kind !== "file") throw new CommanderError("changed_since_plan", "The entry changed");
      if (opts.expect && !identityProven(found, opts.expect)) throw new CommanderError("changed_since_plan", "The file changed");
      const tag = tagOf(found);
      if (!isStrongTag(tag)) throw new CommanderError("unsupported", "The endpoint does not support conditional removal", false, "capability_remove");
      const reply = await call(signal, true, { method: "DELETE", path: here(path), headers: { if: tagged(path, tag) } });
      const status = finish(reply);
      if (status === 412) throw new CommanderError("changed_since_plan", "The file changed");
      if (!ok(status)) throw refusal(status);
    },

    requests: () => transportNow?.requests() ?? 0,
    close() { shutDown = true; transportNow?.close(); transportNow = null; opened = null; },
  };
  return provider;
}
