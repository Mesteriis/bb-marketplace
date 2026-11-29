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
import { CommanderError } from "../../core/errors.ts";
import type { ProbeObservation, WriteAccess } from "../../core/connection-profile.ts";
import { entryFingerprint, type Capability, type Endpoint, type Entry } from "../../core/model.ts";
import { identityProven, timeVerdict } from "../../core/proof.ts";
import { join, parent, type NameSegment, type ResourcePath } from "../../core/path.ts";
import { READ_CHUNK_MAX, type FileProvider, type ListPage, type TempWriteSession } from "../../core/provider.ts";
import {
  createDavTransport, discard, readBody, readHead, type DavConfig, type DavHooks, type DavReply, type DavSecret, type DavStream, type DavTransport,
} from "./webdav-client.ts";
import { childName, decodeHref, nameBytes, normalizeRoot, rootSegments, urlPathOf } from "./webdav-paths.ts";
import { parseMultistatus, type DavItem } from "./webdav-xml.ts";

/** The most a multistatus answer may hold: a directory of 100 000 entries is about 30 MiB. */
const LISTING_MAX = 64 * 1024 * 1024;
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

const xmlEscape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function createWebdavProvider(deps: WebdavProviderDeps): WebdavProvider {
  const { config, endpoint } = deps;
  const root = normalizeRoot(config.root);
  const rootParts = rootSegments(root);
  let opened: Promise<DavTransport> | null = null;
  let transportNow: DavTransport | null = null;
  // A closed provider (its profile changed or was removed) is not usable again: no secret is read and nothing is sent.
  let shutDown = false;
  // Did the last copy that carried a time show that time on the server? Learned from what the server answered, never assumed.
  let timeKept = false;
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

  /** A status the caller did not expect, as the error it stands for. The text of the server is never copied. */
  function refusal(status: number): CommanderError {
    if (status === 401) return new CommanderError("auth_failed", "The server rejected the credentials");
    if (status === 403) return new CommanderError("permission_denied", "The server denied access");
    if (status === 404 || status === 410) return new CommanderError("not_found", "Not found");
    if (status === 405 || status === 501 || status === 415) return new CommanderError("unsupported", "The server does not support this request");
    if (status === 409) return new CommanderError("not_found", "A directory on the path does not exist");
    if (status === 412) return new CommanderError("changed_since_plan", "The entry changed");
    if (status === 423) return new CommanderError("permission_denied", "The entry is locked");
    if (status === 507 || status === 413) return new CommanderError("no_space", "The server has no space");
    if (status === 416) return new CommanderError("invalid_path", "The requested range is outside the file");
    if (status >= 500) return new CommanderError("connection_failed", "The server failed to answer", true);
    return new CommanderError("internal", "The server refused the request");
  }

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

  function entryOf(name: NameSegment, item: DavItem): Entry {
    const { props } = item;
    const hidden = "t" in name && name.t.startsWith(".");
    if (props.collection) {
      return { name, kind: "dir", size: "0", mtimeNs: null, mtimePrecision: "unknown", mode: null, linkTarget: null, hidden };
    }
    const etag = props.etag !== null && props.etag.length > 0 && props.etag.length <= 200 ? props.etag : null;
    const kept = boundTime(props.mtimeNs, etag);
    const modified = props.modified === null ? Number.NaN : Date.parse(props.modified);
    const listed = Number.isFinite(modified) ? nsOf(modified) : null;
    // Without an ETag nothing proves that the same size and the same second are the same file: the time proves nothing.
    const trusted = etag !== null;
    const entry: Entry = {
      name, kind: props.length !== null && /^(0|[1-9]\d{0,19})$/.test(props.length) ? "file" : "other",
      size: props.length !== null && /^(0|[1-9]\d{0,19})$/.test(props.length) ? props.length : "0",
      mtimeNs: kept ?? listed, mtimePrecision: kept !== null ? "ns" : listed === null ? "unknown" : trusted ? "s" : "unknown",
      mode: null, linkTarget: null, hidden,
      ...(etag !== null ? { version: etag } : {}),
    };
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

  function selfOf(items: DavItem[], path: ResourcePath): DavItem | null {
    const want = dirBytes(path);
    for (const item of items) {
      const parts = decodeHref(item.href);
      if (parts !== null && parts.length === want.length && parts.every((part, index) => part.equals(want[index]))) return item;
    }
    return null;
  }

  async function look(path: ResourcePath, signal: AbortSignal): Promise<Entry | null> {
    const items = await propfind(path, "0", signal);
    if (items === null) return null;
    const item = selfOf(items, path) ?? items[0];
    if (!item) return null;
    return entryOf(path.segments.at(-1) ?? rootName, item);
  }

  async function listAll(path: ResourcePath, signal: AbortSignal): Promise<{ name: Buffer; entry: Entry }[]> {
    const items = await propfind(path, "1", signal);
    if (items === null) throw new CommanderError("not_found", "Directory not found");
    const self = selfOf(items, path);
    if (self && !self.props.collection) throw new CommanderError("not_a_directory", "Not a directory");
    const directory = dirBytes(path);
    const rows = new Map<string, { name: Buffer; entry: Entry }>();
    for (const item of items) {
      const parts = decodeHref(item.href);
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

  async function setKeptTime(path: ResourcePath, ns: string, etag: string, signal: AbortSignal): Promise<boolean> {
    const body = `<?xml version="1.0" encoding="utf-8"?><d:propertyupdate xmlns:d="DAV:" xmlns:c="${PROP_NS}"><d:set><d:prop><c:mtime-ns>${xmlEscape(bindTime(ns, etag))}</c:mtime-ns></d:prop></d:set></d:propertyupdate>`;
    try {
      const reply = await call(signal, false, { method: "PROPPATCH", path: here(path), headers: { "content-type": 'application/xml; charset="utf-8"' }, body: Buffer.from(body) });
      if (reply.status !== 207) { discard(reply); return false; }
      const text = (await readBody(reply, 1024 * 1024)).toString("utf8");
      const statuses = [...text.matchAll(/HTTP\/1\.[01]\s+(\d{3})/g)].map((match) => Number(match[1]));
      return statuses.length > 0 && statuses.every((status) => status >= 200 && status < 300);
    } catch (error) {
      if (error instanceof CommanderError && error.code === "cancelled") throw error;
      return false;
    }
  }

  async function openWrite(
    target: ResourcePath, opts: { tempName: NameSegment; size?: string; mtimeNs?: string | null }, signal: AbortSignal,
  ): Promise<TempWriteSession> {
    if (shutDown) throw unavailable();
    requireWrite("write");
    const dir = parent(target);
    if (dir === null || target.segments.length === 0) throw new CommanderError("invalid_path", "Invalid resource path");
    const tempPath = join(dir, opts.tempName);
    const size = opts.size === undefined ? null : BigInt(opts.size);
    const requested = opts.mtimeNs !== undefined && opts.mtimeNs !== null && DIGITS.test(opts.mtimeNs) ? opts.mtimeNs : null;
    const seconds = requested === null ? null : (BigInt(requested) / 1_000_000_000n).toString();
    const timeHeader: Record<string, string> = seconds === null ? {} : { "x-oc-mtime": seconds };

    // The temp name is looked at first: a name that is taken (a file, or a directory that must not be touched) is not ours.
    if (await look(tempPath, signal) !== null) throw new CommanderError("already_exists", "The temporary file exists");
    const created = await call(signal, true, { method: "PUT", path: here(tempPath), headers: { "content-type": "application/octet-stream", ...timeHeader }, body: new Uint8Array() });
    const status = finish(created);
    // 201 is "created"; 204 or 200 says the name was taken between the look and the PUT: it is now empty, and not ours to continue.
    if (status !== 201) {
      if (ok(status)) throw new CommanderError("already_exists", "The temporary file exists");
      throw status === 412 ? new CommanderError("already_exists", "The temporary file exists") : refusal(status);
    }

    let stream: DavStream | null = null;
    let written = 0n;
    let closed = false;
    let broken: CommanderError | null = null;

    const fail = (error: unknown): never => {
      broken = settle(error, true, signal);
      throw broken;
    };

    const removeTemp = async (abortSignal: AbortSignal) => {
      // Only a plain file of this name is removed; a collection that took the name meanwhile is not ours and DELETE is recursive.
      const present = await look(tempPath, abortSignal).catch(() => null);
      if (present === null || present.kind !== "file") return;
      const reply = await call(abortSignal, true, { method: "DELETE", path: here(tempPath) });
      const code = finish(reply);
      if (!ok(code) && code !== 404) throw refusal(code);
    };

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
              headers: { "content-type": "application/octet-stream", ...timeHeader, ...(size === null ? {} : { "content-length": size.toString() }) },
            });
          }
          await stream.write(bytes);
        } catch (error) {
          fail(error);
        }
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
        // The body of the temp is complete only when the server has answered the PUT.
        if (stream !== null) {
          try {
            const reply = await stream.end();
            const status = finish(reply);
            if (!ok(status)) throw refusal(status);
          } catch (error) {
            fail(error);
          }
          stream = null;
        }
        const staged = await look(tempPath, commitSignal).catch((error: unknown) => fail(error));
        if (staged === null || staged.kind !== "file" || BigInt(staged.size) !== written) {
          throw new CommanderError("outcome_unknown", "The temporary file does not hold what was written");
        }

        // The time of the source goes onto the temp before it is published, so the target has it at once.
        let boundTo: string | null = null;
        if (requested !== null && staged.version !== undefined && await setKeptTime(tempPath, requested, staged.version, commitSignal)) boundTo = staged.version;

        let condition: Record<string, string> = { overwrite: "F" };
        if (commitOpts.replace) {
          const present = await look(target, commitSignal);
          if (present === null) {
            if (commitOpts.expectTarget !== null) throw new CommanderError("changed_since_plan", "The target changed");
          } else {
            if (present.kind !== "file") throw new CommanderError("changed_since_plan", "The target changed");
            if (commitOpts.expectTarget !== null && !identityProven(present, commitOpts.expectTarget)) throw new CommanderError("changed_since_plan", "The target changed");
            if (present.version === undefined) throw new CommanderError("unsupported", "The endpoint does not support atomicReplace", false, "capability_atomicReplace");
            condition = { overwrite: "T", if: tagged(target, present.version) };
          }
        }
        let status: number;
        try {
          const reply = await call(commitSignal, true, { method: "MOVE", path: here(tempPath), headers: { destination: absolute(target), ...condition } });
          status = finish(reply);
        } catch (error) {
          throw error;
        }
        if (status === 412) throw commitOpts.replace ? new CommanderError("changed_since_plan", "The target changed") : new CommanderError("already_exists", "The target exists");
        if (!ok(status)) throw refusal(status);
        closed = true;

        // The publication is done; a failure to read it back leaves its outcome to the caller's check.
        let published: Entry | null;
        try {
          published = await look(target, commitSignal);
          if (published !== null && requested !== null && published.version !== undefined) {
            // Some servers give a moved file another ETag: the property is then bound to the new one.
            if (boundTo !== null && published.version !== boundTo && await setKeptTime(target, requested, published.version, commitSignal)) published = await look(target, commitSignal);
            else if (boundTo === null && published.mtimePrecision !== "ns" && await setKeptTime(target, requested, published.version, commitSignal)) published = await look(target, commitSignal);
          }
        } catch {
          throw new CommanderError("outcome_unknown", "The write was published but could not be read back");
        }
        if (published === null) throw new CommanderError("outcome_unknown", "The write was published but could not be read back");
        if (requested !== null) timeKept = timeVerdict(published, { mtimeNs: requested, mtimePrecision: published.mtimePrecision }) === "equal";
        return entryFingerprint(published);
      },
      async abort() {
        if (closed) return;
        closed = true;
        stream?.destroy();
        stream = null;
        await removeTemp(AbortSignal.timeout(15_000));
      },
    };
    return session;
  }

  const provider: WebdavProvider = {
    endpoint,
    writeKind: "temp",
    get keepsCopyTime() { return timeKept; },
    get capabilities(): ReadonlySet<Capability> {
      const granted = access();
      const set = new Set<Capability>(["list", "stat", "read", "seek"]);
      if (granted.write) for (const capability of ["write", "mkdir", "rename", "remove"] as const) set.add(capability);
      if (granted.write && granted.atomicReplace) set.add("atomicReplace");
      return set;
    },

    list: (path, opts, signal) => listPage(path, opts.cursor, opts.limit, signal),

    async stat(path, signal) {
      return look(path, signal);
    },

    async read(path, offset, length, expect, signal) {
      if (path.segments.length === 0) throw new CommanderError("is_a_directory", "Not a file");
      let etag: string | undefined;
      if (expect !== null || length > 0) {
        // The version first: a changed file is refused before any byte is fetched. Without an expectation the name must be a file now.
        const current = await look(path, signal);
        if (expect !== null) {
          if (current === null || current.kind !== "file" || !identityProven(current, expect)) throw new CommanderError("changed_since_plan", "The file changed");
        } else if (current === null) throw new CommanderError("not_found", "Not found");
        else if (current.kind === "dir") throw new CommanderError("is_a_directory", "Not a file");
        else if (current.kind !== "file") throw new CommanderError("unsupported", "Not a regular file");
        etag = current.version;
      }
      if (length === 0) return new Uint8Array();
      if (length > READ_CHUNK_MAX) throw new CommanderError("limit_exceeded", "The read is too large");
      const reply = await call(signal, false, {
        method: "GET", path: here(path),
        headers: { range: `bytes=${offset}-${offset + BigInt(length) - 1n}`, ...(etag ? { "if-match": etag } : {}) },
      });
      if (reply.status === 416) { discard(reply); return new Uint8Array(); }
      if (reply.status === 412) { discard(reply); throw new CommanderError("changed_since_plan", "The file changed"); }
      if (reply.status !== 200 && reply.status !== 206) { discard(reply); throw refusal(reply.status); }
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
      // The answer itself must still be the planned version.
      const served = reply.headers["etag"];
      if (etag && typeof served === "string" && served !== etag) throw new CommanderError("changed_since_plan", "The file changed");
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
      let condition: Record<string, string> = { overwrite: "F" };
      if (opts.replace) {
        if (!granted.atomicReplace) throw new CommanderError("unsupported", "The endpoint does not support atomicReplace", false, "capability_atomicReplace");
        const present = await look(to, signal);
        if (present === null) {
          if (opts.expectTarget !== undefined && opts.expectTarget !== "absent") throw new CommanderError("changed_since_plan", "The target changed");
        } else {
          if (opts.expectTarget === "absent") throw new CommanderError("changed_since_plan", "The target changed");
          if (opts.expectTarget !== undefined && !identityProven(present, opts.expectTarget)) throw new CommanderError("changed_since_plan", "The target changed");
          if (present.version === undefined) throw new CommanderError("unsupported", "The endpoint does not support atomicReplace", false, "capability_atomicReplace");
          condition = { overwrite: "T", if: tagged(to, present.version) };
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
      requireWrite("remove");
      if (opts.kind === "dir") {
        // DELETE of a collection is recursive on every server measured: not one request is sent for it.
        throw new CommanderError("unsupported", "The endpoint does not remove directories", false, "capability_remove");
      }
      if (path.segments.length === 0) throw new CommanderError("permission_denied", "Cannot remove the root");
      const found = await look(path, signal);
      if (found === null) throw new CommanderError(opts.expect ? "changed_since_plan" : "not_found", opts.expect ? "The file changed" : "Not found");
      // What is there now must still be a file: DELETE of a collection that took the name would remove its whole tree.
      if (found.kind !== "file") throw new CommanderError("changed_since_plan", "The entry changed");
      if (opts.expect && !identityProven(found, opts.expect)) throw new CommanderError("changed_since_plan", "The file changed");
      const conditional: Record<string, string> = access().conditionalDelete === true && found.version !== undefined ? { if: tagged(path, found.version) } : {};
      const reply = await call(signal, true, { method: "DELETE", path: here(path), headers: conditional });
      const status = finish(reply);
      if (status === 412) throw new CommanderError("changed_since_plan", "The file changed");
      if (!ok(status)) throw refusal(status);
    },

    requests: () => transportNow?.requests() ?? 0,
    close() { shutDown = true; transportNow?.close(); transportNow = null; opened = null; },
  };
  return provider;
}
