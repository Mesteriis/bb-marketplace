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
import { createHash, randomUUID } from "node:crypto";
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
const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="${PROP_NS}"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/><d:getetag/><c:mtime-ns/></d:prop></d:propfind>`;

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

  /** Time of the source, bound to the version it was set on; the PROPPATCH is conditional on that very version. */
  async function setKeptTime(path: ResourcePath, ns: string, tag: string, signal: AbortSignal): Promise<boolean> {
    const body = `<?xml version="1.0" encoding="utf-8"?><d:propertyupdate xmlns:d="DAV:" xmlns:c="${PROP_NS}"><d:set><d:prop><c:mtime-ns>${xmlEscape(bindTime(ns, tag))}</c:mtime-ns></d:prop></d:set></d:propertyupdate>`;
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
   * DELETE of a file whose version was just proven. Only where the owner's probe proved that DELETE honours a condition, and then
   * conditional on that version; elsewhere nothing is sent: a file swapped for a directory between the look and the DELETE would be
   * removed with its whole tree.
   */
  async function deleteProven(path: ResourcePath, tag: string | null, signal: AbortSignal): Promise<boolean> {
    if (access().conditionalDelete !== true || tag === null) return false;
    const reply = await call(signal, true, { method: "DELETE", path: here(path), headers: { if: tagged(path, tag) } });
    const status = finish(reply);
    if (status === 412) throw new CommanderError("changed_since_plan", "The file changed");
    if (!ok(status) && status !== 404) throw refusal(status);
    return true;
  }

  /** The SHA-256 of what a path serves, read as a stream and never held; more than `limit` bytes is not it. */
  async function remoteSha256(path: ResourcePath, limit: bigint, signal: AbortSignal): Promise<string | null> {
    const reply = await call(signal, false, { method: "GET", path: here(path) });
    if (reply.status !== 200) { discard(reply); return null; }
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
    return hash.digest("hex");
  }

  async function openWrite(
    target: ResourcePath, opts: { tempName: NameSegment; size?: string; mtimeNs?: string | null }, signal: AbortSignal,
  ): Promise<TempWriteSession> {
    if (shutDown) throw unavailable();
    const mode = requireWrite("write");
    // The check window is the owner's choice: without a probe that proved every condition a write is refused before any request.
    // Atomic mode sends the proven conditions on the content PUT and on the MOVE; window mode sends none of them.
    const atomic = !mode.window;
    const dir = parent(target);
    if (dir === null || target.segments.length === 0) throw new CommanderError("invalid_path", "Invalid resource path");
    const tempPath = join(dir, opts.tempName);
    const size = opts.size === undefined ? null : BigInt(opts.size);
    const requested = opts.mtimeNs !== undefined && opts.mtimeNs !== null && DIGITS.test(opts.mtimeNs) ? opts.mtimeNs : null;
    const seconds = requested === null ? null : (BigInt(requested) / 1_000_000_000n).toString();
    const timeHeader: Record<string, string> = seconds === null ? {} : { "x-oc-mtime": seconds };

    // The temp name is reserved atomically. A look followed by a PUT leaves a gap in which another writer's file would be
    // overwritten; instead an empty file is written under a random name nobody can hold (If-None-Match: * too), and MOVEd to
    // the temp name with Overwrite: F, which the server itself refuses when the name is taken (the probe proved that
    // before any write was offered). Whatever is at the temp name afterwards was free when it was reserved.
    const stagePath = join(dir, { t: `.commander-stage-${randomUUID()}` });
    const staging = await call(signal, true, { method: "PUT", path: here(stagePath), headers: { "content-type": "application/octet-stream", "if-none-match": "*", ...timeHeader }, body: new Uint8Array() });
    const stageStatus = finish(staging);
    if (stageStatus !== 201) throw ok(stageStatus) ? new CommanderError("internal", "The staging name was taken") : refusal(stageStatus);
    let reserved = false;
    try {
      const moved = await call(signal, true, { method: "MOVE", path: here(stagePath), headers: { destination: absolute(tempPath), overwrite: "F" } });
      const status = finish(moved);
      if (status === 412) throw new CommanderError("already_exists", "The temporary file exists");
      if (!ok(status)) throw refusal(status);
      reserved = true;
    } finally {
      if (!reserved) {
        // The empty staging file is ours; it is removed only after its version is proven (a failed look removes nothing).
        const mine = await look(stagePath, AbortSignal.timeout(15_000)).catch(() => null);
        // Without a proven conditional DELETE the empty staging file stays (its name begins `.commander-stage-`).
        if (mine !== null && mine.kind === "file" && mine.size === "0") await deleteProven(stagePath, tagOf(mine), AbortSignal.timeout(15_000)).catch(() => false);
      }
    }
    const reservation = await look(tempPath, signal).catch((error: unknown) => { throw settle(error, true, signal); });
    if (reservation === null || reservation.kind !== "file") throw new CommanderError("outcome_unknown", "The temporary file could not be confirmed");
    const reservedTag = tagOf(reservation);
    if (atomic && reservedTag === null) throw new CommanderError("unsupported", "The endpoint does not support write", false, "capability_write");

    let stream: DavStream | null = null;
    let written = 0n;
    let closed = false;
    let broken: CommanderError | null = null;
    // The version of the temp that this session produced (null: the server gives no ETag, and content decides).
    let ownTag: string | null = tagOf(reservation);
    const hash = createHash("sha256");
    let hashProvenTag: string | null = null; // only a strong tag

    const fail = (error: unknown): never => {
      broken = settle(error, true, signal);
      throw broken;
    };

    /**
     * Is the temp what this session left there? By the ETag the server gave this write; where that is missing, or the server
     * changes the tag after the upload (rclone sets the time after it), by its size and the SHA-256 of its content. A file of
     * another size, or of other bytes, is never taken for ours.
     */
    async function provenOwn(present: Entry, abortSignal: AbortSignal): Promise<boolean> {
      const tag = tagOf(present);
      if (sameStrongTag(tag, ownTag)) return true;
      if (BigInt(present.size) !== written) return false;
      if (written === 0n) return true;
      // A version whose content was already read back and matched is not read again while its tag is unchanged.
      if (sameStrongTag(tag, hashProvenTag)) return true;
      const same = await remoteSha256(tempPath, written, abortSignal) === hash.copy().digest("hex");
      if (same && isStrongTag(tag)) hashProvenTag = tag;
      return same;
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
          if (stream === null) {
            const live = await transport(writeSignal);
            stream = await live.stream({
              method: "PUT", path: here(tempPath), signal: writeSignal,
              headers: {
                "content-type": "application/octet-stream", ...timeHeader, ...(size === null ? {} : { "content-length": size.toString() }),
                // Atomic mode: the content replaces only the reservation this session made; the check window sends no condition.
                ...(atomic ? { if: tagged(tempPath, reservedTag!) } : {}),
              },
            });
          }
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
        // The body of the temp is complete only when the server has answered the PUT; its ETag is this write's version.
        if (stream !== null) {
          try {
            const reply = await stream.end();
            const status = finish(reply);
            // 412: the reservation was replaced before the content arrived (atomic mode's condition); nothing was written.
            if (status === 412) throw new CommanderError("changed_since_plan", "The temporary file changed");
            if (!ok(status)) throw refusal(status);
            const served = reply.headers["etag"];
            ownTag = typeof served === "string" ? served : null;
          } catch (error) {
            fail(error);
          }
          stream = null;
          // A server that answers the PUT without an ETag leaves the proof to the content (SHA-256 of what stands there).
        }
        // The time of the source goes onto the temp before it is published, so the target has it at once. The PROPPATCH is
        // conditional on the temp's version; it is never repeated on the target (an ETag that changed there proves nothing).
        if (requested !== null) {
          // The tag as the server shows it now (it may spell the version of the PUT's answer differently, weak or strong, or the
          // PUT gave none, as Apache's does): the time is bound to that spelling, and only to a version proven to be this write's.
          const shown = await look(tempPath, commitSignal).catch((error: unknown) => fail(error));
          const shownTag = tagOf(shown);
          if (shown !== null && shown.kind === "file" && shownTag !== null && await provenOwn(shown, commitSignal).catch(() => false)) {
            await setKeptTime(tempPath, requested, shownTag, commitSignal);
          }
        }
        // The last look comes right before the MOVE: what stands at the temp name must be this write's version.
        const staged = await look(tempPath, commitSignal).catch((error: unknown) => fail(error));
        if (staged === null || staged.kind !== "file" || BigInt(staged.size) !== written) {
          throw new CommanderError("outcome_unknown", "The temporary file does not hold what was written");
        }
        // What stands at the temp name must be the version this write produced: another writer's file of the same size is not published.
        let proven: boolean;
        try {
          proven = await provenOwn(staged, commitSignal);
        } catch (error) {
          throw settle(error, true, commitSignal);
        }
        if (!proven) throw new CommanderError("outcome_unknown", "The temporary file is not the one that was written");

        // Atomic mode: the MOVE is conditional on the version of the source that was just proven, and for a replacement on the
        // destination's too; the check window sends no condition on the source. A condition needs a tag to name.
        const stagedTag = tagOf(staged);
        if (atomic && stagedTag === null) throw new CommanderError("unsupported", "The endpoint does not support write", false, "capability_write");
        const sourceCondition = atomic ? [tagged(tempPath, stagedTag!)] : [];
        let condition: Record<string, string> = { overwrite: "F", ...(sourceCondition.length > 0 ? { if: sourceCondition.join(" ") } : {}) };
        if (commitOpts.replace) {
          const present = await look(target, commitSignal);
          if (present === null) {
            if (commitOpts.expectTarget !== null) throw new CommanderError("changed_since_plan", "The target changed");
          } else {
            if (present.kind !== "file") throw new CommanderError("changed_since_plan", "The target changed");
            if (commitOpts.expectTarget !== null && !identityProven(present, commitOpts.expectTarget)) throw new CommanderError("changed_since_plan", "The target changed");
            const presentTag = tagOf(present);
            if (presentTag === null) throw new CommanderError("unsupported", "The endpoint does not support atomicReplace", false, "capability_atomicReplace");
            condition = { overwrite: "T", if: [...sourceCondition, tagged(target, presentTag)].join(" ") };
          }
        }
        const reply = await call(commitSignal, true, { method: "MOVE", path: here(tempPath), headers: { destination: absolute(target), ...condition } });
        const status = finish(reply);
        if (status === 412) throw commitOpts.replace ? new CommanderError("changed_since_plan", "The target changed") : new CommanderError("already_exists", "The target exists");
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
        // connection is broken the content PUT may or may not have been applied, and the version stays the reservation's.
        if (stream !== null && !broken) {
          try {
            const reply = await stream.end();
            discard(reply);
            const served = reply.headers["etag"];
            if (ok(reply.status)) ownTag = typeof served === "string" ? served : null;
          } catch {
            // Unknown: judged below by what stands at the temp name.
          }
        }
        stream?.destroy();
        stream = null;
        // Only a file proven to be this session's is removed. A look that fails, or a file that is not provably ours, removes
        // nothing: the temp is left and the abort says so.
        let present: Entry | null;
        try {
          present = await look(tempPath, abortSignal);
        } catch {
          throw new CommanderError("outcome_unknown", "The temporary file could not be checked and was left");
        }
        if (present === null) return;
        let proven = false;
        try {
          proven = present.kind === "file" && await provenOwn(present, abortSignal);
        } catch {
          proven = false;
        }
        if (!proven) throw new CommanderError("outcome_unknown", "The temporary file is not provably this write's and was left");
        // Removed only where a conditional DELETE was proven; elsewhere the file stays, and the owner gets its path.
        if (!await deleteProven(tempPath, tagOf(present), abortSignal)) {
          throw new CommanderError("outcome_unknown", `The temporary file ${displayPath(tempPath)} was left: this server cannot remove it safely`);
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
      const fromTag = granted.window ? null : tagOf(await look(from, signal));
      const sourceCondition = fromTag === null ? [] : [tagged(from, fromTag)];
      let condition: Record<string, string> = { overwrite: "F", ...(sourceCondition.length > 0 ? { if: sourceCondition.join(" ") } : {}) };
      if (opts.replace) {
        if (!granted.atomicReplace) throw new CommanderError("unsupported", "The endpoint does not support atomicReplace", false, "capability_atomicReplace");
        const present = await look(to, signal);
        if (present === null) {
          if (opts.expectTarget !== undefined && opts.expectTarget !== "absent") throw new CommanderError("changed_since_plan", "The target changed");
        } else {
          if (opts.expectTarget === "absent") throw new CommanderError("changed_since_plan", "The target changed");
          if (opts.expectTarget !== undefined && !identityProven(present, opts.expectTarget)) throw new CommanderError("changed_since_plan", "The target changed");
          const presentTag = tagOf(present);
          if (presentTag === null) throw new CommanderError("unsupported", "The endpoint does not support atomicReplace", false, "capability_atomicReplace");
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
      if (tag === null) throw new CommanderError("unsupported", "The endpoint does not support conditional removal", false, "capability_remove");
      const reply = await call(signal, true, { method: "DELETE", path: here(path), headers: { if: tagged(path, tag!) } });
      const status = finish(reply);
      if (status === 412) throw new CommanderError("changed_since_plan", "The file changed");
      if (!ok(status)) throw refusal(status);
    },

    requests: () => transportNow?.requests() ?? 0,
    close() { shutDown = true; transportNow?.close(); transportNow = null; opened = null; },
  };
  return provider;
}
