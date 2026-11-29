// FileProvider for S3-compatible storage (stage 2b, ADR 0003). Directories are prefixes; writes are direct (a single
// PutObject up to 8 MiB, otherwise a multipart upload) and never go through a temporary object; `rename` is not
// declared (a move is a copy and a removal, by the core's rule). Every write capability comes from the owner's probe of
// the profile or from the owner's explicit check-window consent: `access()` says which.
//
// Check windows, by design (ADR 0003 §3.2, §4). They exist only where the server does not honour a condition:
// - an owner-confirmed `checkWindowConsent` create: HEAD, then PutObject/Complete; a concurrent writer between the two is lost;
// - remove: HEAD, then DELETE; both servers measured ignore If-Match on DELETE, so a change in between is lost;
// - mkdir: the marker is written unconditionally on a server without a confirmed atomic create.
// A condition is sent whenever the probe confirmed that the server honours it, and then there is no window.
import {
  AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, DeleteObjectCommand,
  GetObjectCommand, HeadObjectCommand, ListMultipartUploadsCommand, ListObjectsV2Command, PutObjectCommand, UploadPartCommand,
  type HeadObjectCommandOutput,
} from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";
import { CommanderError } from "../../core/errors.ts";
import type { WriteAccess, ProbeObservation } from "../../core/connection-profile.ts";
import { entryFingerprint, type Capability, type Endpoint, type Entry } from "../../core/model.ts";
import { identityProven } from "../../core/proof.ts";
import { NameSegment, type ResourcePath } from "../../core/path.ts";
import { READ_CHUNK_MAX, type DirectWriteSession, type FileProvider, type ListPage } from "../../core/provider.ts";
import { locate, nameOfObject, nameOfPrefix, prefixOfDir } from "../../core/s3-keys.ts";
import { createS3Transport, translateS3Error, type S3Config, type S3Secret, type S3Transport, type TransportHooks } from "./s3-client.ts";

export const SINGLE_PUT_MAX = 8 * 1024 * 1024;
export const PART_SIZE = 16 * 1024 * 1024;
export const MAX_PARTS = 9000;
const HEAD_CONCURRENCY = 8;
const MTIME_CACHE_MAX = 20_000;
const MARKER_TYPE = "application/x-directory";

export interface S3ProviderDeps {
  endpoint: Endpoint;
  config: S3Config;
  /** The secret of the profile's current target; read once, when the first request is made. Never logged. */
  secret(signal: AbortSignal): Promise<S3Secret>;
  /** What the profile allows now, given what the server has shown (its `Server` header). Re-read at every use. */
  access(observed: ProbeObservation): WriteAccess;
  hooks?: TransportHooks;
}

export interface S3Provider extends FileProvider {
  readonly writeKind: "direct";
  requests(): number;
  close(): void;
}

const cancelled = () => new CommanderError("cancelled", "Cancelled");
const notEmpty = () => new CommanderError("is_a_directory", "Directory is not empty", false, "not_empty");
const nsOf = (date: Date) => (BigInt(date.getTime()) * 1_000_000n).toString();
const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const sha256Base64 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("base64");
const compare = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** At most `limit` bytes of a body; one more byte closes the body and fails. */
async function readLimited(body: AsyncIterable<Uint8Array> & { destroy?: () => void }, limit: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of body) {
    total += chunk.length;
    if (total > limit) {
      body.destroy?.();
      throw new CommanderError("internal", "The server returned more than was asked");
    }
    chunks.push(chunk);
  }
  const joined = Buffer.concat(chunks);
  return new Uint8Array(joined.buffer, joined.byteOffset, joined.length);
}

async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  }));
  return results;
}

export function createS3Provider(deps: S3ProviderDeps): S3Provider {
  const { config, endpoint } = deps;
  const bucket = config.bucket;
  let opened: Promise<S3Transport> | null = null;
  let transportNow: S3Transport | null = null;
  // A closed provider (its profile changed or was removed) is not usable again: no secret is read and nothing is sent.
  let shutDown = false;
  const unavailable = () => new CommanderError("not_found", "Endpoint is unavailable");
  // The uploads this provider opened, by owner label: S3 cannot list the metadata of an unfinished upload, so a lost
  // answer of CreateMultipartUpload can be found again only within this process (ADR 0003 §5.7: a lifecycle rule
  // AbortIncompleteMultipartUpload is the owner's net for the rest).
  const owned = new Map<string, Set<string>>();
  const mtimes = new Map<string, string | null>();

  const observed = (): ProbeObservation => {
    const server = transportNow?.server();
    return server === undefined ? {} : { server };
  };
  const access = () => deps.access(observed());

  function transport(signal: AbortSignal): Promise<S3Transport> {
    if (shutDown) return Promise.reject(unavailable());
    if (signal.aborted) return Promise.reject(cancelled());
    opened ??= deps.secret(signal).then((secret) => {
      // Closed while Vault was answering: the secret that arrives now is not used for a connection.
      if (shutDown) throw unavailable();
      return (transportNow = createS3Transport(config, secret, deps.hooks));
    }, (error: unknown) => {
      opened = null;
      throw error;
    });
    return opened;
  }

  /** One request; a failure is a CommanderError. For a mutation, a failure that leaves the outcome open is `outcome_unknown`. */
  async function call<T>(signal: AbortSignal, mutation: boolean, run: (client: S3Transport["client"], options: { abortSignal: AbortSignal }) => Promise<T>): Promise<T> {
    const live = await transport(signal);
    if (signal.aborted) throw cancelled();
    if (shutDown) throw unavailable();
    try {
      return await run(live.client, { abortSignal: signal });
    } catch (error) {
      const { error: failure, definite } = translateS3Error(error, signal);
      if (mutation && !definite && failure.code !== "cancelled") {
        throw new CommanderError("outcome_unknown", "The outcome of the write is unknown");
      }
      throw failure;
    }
  }

  const noKey = (error: unknown) => error instanceof CommanderError && error.code === "not_found";

  function fileEntry(name: NameSegment, head: Pick<HeadObjectCommandOutput, "ContentLength" | "ETag" | "LastModified" | "Metadata">): Entry {
    const kept = head.Metadata?.["mtime"];
    const keptValid = typeof kept === "string" && /^(0|[1-9]\d{0,21})$/.test(kept);
    const modified = head.LastModified ? nsOf(head.LastModified) : null;
    const hidden = "t" in name && name.t.startsWith(".");
    return {
      name, kind: "file", size: String(head.ContentLength ?? 0),
      mtimeNs: keptValid ? kept : modified, mtimePrecision: keptValid ? "ns" : modified === null ? "unknown" : "s",
      mode: null, linkTarget: null, hidden,
      ...(head.ETag ? { version: head.ETag } : {}),
    };
  }

  const dirEntry = (name: NameSegment): Entry => ({
    name, kind: "dir", size: "0", mtimeNs: null, mtimePrecision: "unknown", mode: null, linkTarget: null, hidden: "t" in name && name.t.startsWith("."),
  });
  const otherEntry = (name: NameSegment): Entry => ({ ...dirEntry(name), kind: "other", hidden: false });

  async function head(key: string, signal: AbortSignal): Promise<HeadObjectCommandOutput | null> {
    try {
      return await call(signal, false, (client, options) => client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), options));
    } catch (error) {
      if (noKey(error)) return null;
      throw error;
    }
  }

  /** True when anything lives under the prefix. */
  async function populated(prefix: string, signal: AbortSignal): Promise<boolean> {
    const out = await call(signal, false, (client, options) =>
      client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: 1 }), options));
    return (out.Contents?.length ?? 0) > 0;
  }

  /** The entry a path names: a directory wins over an object of the same name (that object is reached by its alias). */
  async function lookup(path: ResourcePath, signal: AbortSignal): Promise<{ entry: Entry; key: string | null } | null> {
    const place = locate(path);
    if (place === null) return { entry: dirEntry({ t: bucket }), key: null };
    const { parent, leaf } = place;
    if (leaf.kind === "object") {
      const key = parent + leaf.rest;
      const found = await head(key, signal);
      return found ? { entry: fileEntry(path.segments.at(-1)!, found), key } : null;
    }
    if (leaf.kind === "prefix") {
      return await populated(parent + leaf.rest, signal) ? { entry: otherEntry(path.segments.at(-1)!), key: null } : null;
    }
    const key = parent + leaf.text;
    const name = { t: leaf.text };
    const [found, isDir] = await Promise.all([head(key, signal), populated(key + "/", signal)]);
    if (isDir) return { entry: dirEntry(name), key: null };
    return found ? { entry: fileEntry(name, found), key } : null;
  }

  /** The `mtime` metadata of listed objects: a listing has only LastModified, so each file costs a HEAD, once per version. */
  async function withTimes(entries: Entry[], keys: Map<Entry, { key: string; etag: string; modified: number }>, signal: AbortSignal): Promise<void> {
    const todo = entries.filter((entry) => keys.has(entry));
    await mapLimit(todo, HEAD_CONCURRENCY, async (entry) => {
      const { key, etag, modified } = keys.get(entry)!;
      const cacheKey = `${key}\0${etag}\0${modified}`;
      let kept = mtimes.get(cacheKey);
      if (kept === undefined) {
        // The HEAD must describe the version that was listed: another ETag is another object, its time is not this entry's
        // and is not cached. One more look; if it still differs, the entry keeps its listed time.
        let found: HeadObjectCommandOutput | null = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            found = await head(key, signal);
          } catch (error) {
            if (error instanceof CommanderError && error.code === "changed_since_plan") found = null;
            else throw error;
          }
          if (found?.ETag === etag) break;
          found = null;
        }
        if (found === null) return;
        const value = found.Metadata?.["mtime"];
        kept = typeof value === "string" && /^(0|[1-9]\d{0,21})$/.test(value) ? value : null;
        if (mtimes.size >= MTIME_CACHE_MAX) mtimes.delete(mtimes.keys().next().value!);
        mtimes.set(cacheKey, kept);
      }
      if (kept !== null) {
        entry.mtimeNs = kept;
        entry.mtimePrecision = "ns";
      }
    });
  }

  async function listPage(path: ResourcePath, cursor: string | null, limit: number, signal: AbortSignal): Promise<ListPage> {
    const prefix = prefixOfDir(path);
    let token = cursor;
    for (;;) {
      const out = await call(signal, false, (client, options) => client.send(new ListObjectsV2Command({
        Bucket: bucket, Prefix: prefix, Delimiter: "/", MaxKeys: Math.min(limit, 1000), ...(token ? { ContinuationToken: token } : {}),
      }), options));
      const prefixes = (out.CommonPrefixes ?? []).flatMap((item) => (item.Prefix === undefined ? [] : [item.Prefix]));
      const prefixSet = new Set(prefixes);
      const objects = (out.Contents ?? []).flatMap((item) => (item.Key === undefined ? [] : [item]));
      const next = out.IsTruncated ? out.NextContinuationToken ?? null : null;
      // The object x sorts before the prefix x/: one that is the last of the page may meet its prefix on the next page.
      const raws = [...prefixes, ...objects.map((item) => item.Key!)].sort(compare);
      const last = raws.at(-1);
      const colliding = new Set<string>();
      for (const item of objects) {
        const key = item.Key!;
        if (key === prefix) continue;
        if (prefixSet.has(key + "/")) colliding.add(key);
        else if (next !== null && last !== undefined && compare(key + "/", last) > 0) {
          if (await populated(key + "/", signal)) colliding.add(key);
        }
      }
      const rows: { raw: string; entry: Entry; time?: { key: string; etag: string; modified: number } }[] = [];
      for (const value of prefixes) {
        const { kind, name } = nameOfPrefix(value.slice(prefix.length, -1));
        if (!NameSegment.safeParse(name).success) continue;
        rows.push({ raw: value, entry: kind === "dir" ? dirEntry(name) : otherEntry(name) });
      }
      for (const item of objects) {
        const key = item.Key!;
        const size = String(item.Size ?? 0);
        if (key === prefix) {
          // The directory's own marker: hidden when empty, an `other` when it carries content.
          if (size !== "0") rows.push({ raw: key, entry: { ...otherEntry({ b: "/w==" }), size } });
          continue;
        }
        const { name } = nameOfObject(key.slice(prefix.length), colliding.has(key));
        if (!NameSegment.safeParse(name).success) continue;
        const entry = fileEntry(name, { ContentLength: item.Size, ETag: item.ETag, LastModified: item.LastModified });
        rows.push({ raw: key, entry, time: { key, etag: item.ETag ?? "", modified: item.LastModified?.getTime() ?? 0 } });
      }
      rows.sort((a, b) => compare(a.raw, b.raw));
      const entries = rows.map((row) => row.entry);
      await withTimes(entries, new Map(rows.flatMap((row) => (row.time ? [[row.entry, row.time] as const] : []))), signal);
      token = next;
      if (entries.length > 0 || token === null) {
        if (entries.length === 0 && cursor === null && path.segments.length > 0) await requireDirectory(path, signal);
        return { entries, cursor: token };
      }
    }
  }

  /** A listing that found nothing: a path that is a file is not a directory, one that is nothing is not found. */
  async function requireDirectory(path: ResourcePath, signal: AbortSignal): Promise<void> {
    const found = await lookup(path, signal);
    if (found === null) throw new CommanderError("not_found", "Directory not found");
    if (found.entry.kind === "file") throw new CommanderError("not_a_directory", "Not a directory");
    if (found.entry.kind === "other") throw new CommanderError("invalid_path", "Not a directory");
  }

  function requireWrite(capability: Capability): WriteAccess {
    const granted = access();
    if (!granted.write) throw new CommanderError("unsupported", `The endpoint does not support ${capability}`, false, `capability_${capability}` as never);
    return granted;
  }

  /** The key of a new object at a plain path. An alias, the root, or a name that is a directory cannot be written. */
  function writeKey(target: ResourcePath): string {
    const place = locate(target);
    if (place === null || place.leaf.kind !== "plain") throw new CommanderError("invalid_path", "Invalid resource path");
    return place.parent + place.leaf.text;
  }

  async function abortUpload(key: string, uploadId: string, signal: AbortSignal): Promise<void> {
    try {
      await call(signal, false, (client, options) => client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: uploadId }), options));
    } catch (error) {
      if (!noKey(error)) throw error;
    }
  }

  async function openWrite(target: ResourcePath, opts: { tempName: NameSegment; size?: string; mtimeNs?: string | null }, signal: AbortSignal): Promise<DirectWriteSession> {
    if (shutDown) throw unavailable();
    requireWrite("write");
    const key = writeKey(target);
    const hint = opts.size === undefined ? null : BigInt(opts.size);
    const multipart = hint !== null && hint > BigInt(SINGLE_PUT_MAX);
    if (hint !== null && hint > BigInt(PART_SIZE) * BigInt(MAX_PARTS)) {
      throw new CommanderError("limit_exceeded", "The file is too large for one S3 object");
    }
    const metadata = { commander: "1", ...(opts.mtimeNs ? { mtime: opts.mtimeNs } : {}) };
    const owner = "t" in opts.tempName ? opts.tempName.t : opts.tempName.b;
    let uploadId: string | null = null;
    if (multipart) {
      const created = await call(signal, true, (client, options) => client.send(new CreateMultipartUploadCommand({
        Bucket: bucket, Key: key, Metadata: metadata, ChecksumAlgorithm: "SHA256",
      }), options));
      if (!created.UploadId) throw new CommanderError("internal", "The server did not return an upload id");
      uploadId = created.UploadId;
      owned.set(owner, (owned.get(owner) ?? new Set()).add(uploadId));
    }
    const parts: { number: number; etag: string; size: number; sha256: string }[] = [];
    let buffer: Buffer[] = [];
    let buffered = 0;
    let written = 0n;
    let closed = false;

    async function sendPart(body: Buffer, signal: AbortSignal) {
      const number = parts.length + 1;
      const sent = await call(signal, true, (client, options) => client.send(new UploadPartCommand({
        Bucket: bucket, Key: key, UploadId: uploadId!, PartNumber: number, Body: body, ContentLength: body.length,
        ChecksumSHA256: sha256Base64(body),
      }), options));
      if (!sent.ETag) throw new CommanderError("internal", "The server did not return a part tag");
      parts.push({ number, etag: sent.ETag, size: body.length, sha256: sha256Hex(body) });
    }

    async function flush(signal: AbortSignal) {
      if (buffered === 0) return;
      const body = Buffer.concat(buffer);
      buffer = [];
      buffered = 0;
      await sendPart(body, signal);
    }

    const session: DirectWriteSession = {
      kind: "direct",
      uploadId,
      // Every part, the one still waiting in the buffer included: it is sent as it is at commit.
      evidence: () => (multipart
        ? "v1:" + [...parts.map((part) => `${part.size}:${part.sha256}`), ...(buffered > 0 ? [`${buffered}:${sha256Hex(Buffer.concat(buffer))}`] : [])].join(",")
        : undefined),
      async write(offset, bytes, signal) {
        if (closed) throw new CommanderError("internal", "The write session is closed");
        if (signal.aborted) throw cancelled();
        if (offset !== written) throw new CommanderError("invalid_path", "Writes must arrive in order without gaps");
        written += BigInt(bytes.length);
        if (!multipart && written > BigInt(SINGLE_PUT_MAX)) {
          throw new CommanderError("limit_exceeded", "A write above 8 MiB needs its size known when it is opened");
        }
        buffer.push(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length));
        buffered += bytes.length;
        if (multipart) while (buffered >= PART_SIZE) {
          // A part is exactly PART_SIZE: the rest stays for the next one.
          const joined = Buffer.concat(buffer);
          buffer = [joined.subarray(PART_SIZE)];
          buffered = joined.length - PART_SIZE;
          await sendPart(joined.subarray(0, PART_SIZE), signal);
        }
      },
      async commit(opts, signal) {
        if (closed) throw new CommanderError("internal", "The write session is closed");
        const granted = requireWrite("write");
        if (opts.replace && !granted.atomicReplace) {
          throw new CommanderError("unsupported", "The endpoint does not support atomicReplace", false, "capability_atomicReplace");
        }
        if (hint !== null && written !== hint) throw new CommanderError("internal", "The bytes written differ from the announced size");
        // Where the name already means a directory nothing is written: an object there would hide behind its alias.
        if (await populated(key + "/", signal)) {
          throw opts.replace
            ? new CommanderError("changed_since_plan", "The name is a directory now")
            : new CommanderError("already_exists", "The target exists");
        }
        let condition: { IfNoneMatch?: string; IfMatch?: string } = {};
        if (opts.replace) {
          if (opts.expectTarget !== null) {
            const current = await head(key, signal);
            if (current === null) throw new CommanderError("changed_since_plan", "The target changed");
            const present = fileEntry({ t: "x" }, current);
            if (!identityProven(present, opts.expectTarget)) throw new CommanderError("changed_since_plan", "The target changed");
            if (current.ETag) condition = { IfMatch: current.ETag };
          }
        } else if (granted.window) {
          // No atomic create on this server (the owner accepted the window): look first, then write.
          if (await head(key, signal)) throw new CommanderError("already_exists", "The target exists");
        } else {
          condition = { IfNoneMatch: "*" };
        }
        try {
          if (multipart) {
            await flush(signal);
            await call(signal, true, (client, options) => client.send(new CompleteMultipartUploadCommand({
              Bucket: bucket, Key: key, UploadId: uploadId!,
              MultipartUpload: { Parts: parts.map((part) => ({ PartNumber: part.number, ETag: part.etag, ChecksumSHA256: Buffer.from(part.sha256, "hex").toString("base64") })) },
              ...condition,
            }), options));
          } else {
            const body = Buffer.concat(buffer);
            await call(signal, true, (client, options) => client.send(new PutObjectCommand({
              Bucket: bucket, Key: key, Body: body, ContentLength: body.length, Metadata: metadata,
              ChecksumSHA256: sha256Base64(body), ...condition,
            }), options));
          }
        } catch (error) {
          // A refusal by a condition is a definite "not published".
          if (error instanceof CommanderError && error.code === "changed_since_plan") {
            throw opts.replace ? error : new CommanderError("already_exists", "The target exists");
          }
          throw error;
        }
        closed = true;
        buffer = [];
        if (uploadId !== null) owned.get(owner)?.delete(uploadId);
        // The publication is done; a failure to read it back leaves its outcome to the caller's check.
        let published: HeadObjectCommandOutput | null;
        try {
          published = await head(key, signal);
        } catch {
          throw new CommanderError("outcome_unknown", "The write was published but could not be read back");
        }
        if (!published) throw new CommanderError("outcome_unknown", "The write was published but could not be read back");
        return entryFingerprint(fileEntry({ t: "x" }, published));
      },
      async abort() {
        if (closed) return;
        closed = true;
        buffer = [];
        if (uploadId !== null) {
          const id = uploadId;
          owned.get(owner)?.delete(id);
          await abortUpload(key, id, AbortSignal.timeout(15_000));
        }
      },
    };
    return session;
  }

  const provider: S3Provider = {
    endpoint,
    writeKind: "direct",
    // Only what the owner's fresh probe proved: the server gave back the time written with an object.
    get keepsCopyTime(): boolean { return access().keepsTime === true; },
    get capabilities(): ReadonlySet<Capability> {
      const granted = access();
      const set = new Set<Capability>(["list", "stat", "read", "seek"]);
      if (granted.write) for (const capability of ["write", "mkdir", "remove"] as const) set.add(capability);
      if (granted.write && granted.atomicReplace) set.add("atomicReplace");
      return set;
    },

    list: (path, opts, signal) => listPage(path, opts.cursor, opts.limit, signal),

    async stat(path, signal) {
      return (await lookup(path, signal))?.entry ?? null;
    },

    async read(path, offset, length, expect, signal) {
      const place = locate(path);
      if (place === null || place.leaf.kind === "prefix") throw new CommanderError("is_a_directory", "Not a file");
      const key = place.parent + (place.leaf.kind === "plain" ? place.leaf.text : place.leaf.rest);
      let etag = expect?.version;
      if (expect === null) {
        // Nothing planned to hold on to: the name must be a file now.
        const found = await lookup(path, signal);
        if (found === null) throw new CommanderError("not_found", "Not found");
        if (found.entry.kind !== "file") throw new CommanderError("is_a_directory", "Not a file");
        etag = found.entry.version;
      } else if (etag === undefined) {
        const current = await head(key, signal);
        if (current === null) throw new CommanderError("changed_since_plan", "The file changed");
        if (!identityProven(fileEntry({ t: "x" }, current), expect)) throw new CommanderError("changed_since_plan", "The file changed");
        etag = current.ETag;
      }
      if (length === 0) return new Uint8Array();
      if (length > READ_CHUNK_MAX) throw new CommanderError("limit_exceeded", "The read is too large");
      try {
        const out = await call(signal, false, (client, options) => client.send(new GetObjectCommand({
          Bucket: bucket, Key: key, Range: `bytes=${offset}-${offset + BigInt(length) - 1n}`, ...(etag ? { IfMatch: etag } : {}),
        }), options));
        // The body is read as a stream with the asked length as the limit: a server that ignores Range sends the whole object,
        // and it must not be held in memory. A whole-object answer is not a ranged one: only offset 0 can use its start.
        const refuseBody = (message: string): never => {
          (out.Body as { destroy?: () => void }).destroy?.();
          throw new CommanderError("internal", message);
        };
        if (out.ContentRange === undefined) {
          if (offset > 0n) refuseBody("The server ignored the requested range");
        } else {
          // The answer must be the part that was asked for: where it starts and how far it goes.
          const range = /^bytes (\d+)-(\d+)\/(?:\d+|\*)$/.exec(out.ContentRange);
          if (!range) refuseBody("The server answered with an unreadable range");
          const first = BigInt(range![1]);
          if (first !== offset || BigInt(range![2]) - first + 1n > BigInt(length)) refuseBody("The server answered with another part than requested");
        }
        const bytes = await readLimited(out.Body as AsyncIterable<Uint8Array> & { destroy?: () => void }, length);
        if (out.ContentRange !== undefined) {
          const end = BigInt(/-(\d+)\//.exec(out.ContentRange)![1]);
          if (BigInt(bytes.length) !== end - offset + 1n) throw new CommanderError("internal", "The server answered with another length than its range");
        }
        if (etag && out.ETag !== undefined && out.ETag !== etag) throw new CommanderError("changed_since_plan", "The file changed");
        return bytes;
      } catch (error) {
        // An offset at or past the end (and any range of an empty object) is an empty read.
        if (error instanceof CommanderError && error.code === "invalid_path" && error.message.includes("range")) return new Uint8Array();
        throw error;
      }
    },

    openWrite,

    async abortDirect(target, uploadId, signal, owner, saved) {
      const key = writeKey(target);
      if (uploadId !== null) {
        await abortUpload(key, uploadId, signal);
        return;
      }
      // The full intent of a single request (no evidence of parts) opened no upload: nothing to find.
      if (saved?.completeIntent === true && saved.evidence === undefined) return;
      // No id, and an upload may have been started whose answer was lost. Success only when it is proven that none is left:
      // S3 shows no label on an unfinished upload, so the key and the start time prove nothing about who opened one.
      // This process's own (by owner) are aborted; any other upload of the key stays and the cleanup is not proven.
      const label = "t" in owner ? owner.t : owner.b;
      const mine = owned.get(label) ?? new Set<string>();
      const listed = await call(signal, false, (client, options) =>
        client.send(new ListMultipartUploadsCommand({ Bucket: bucket, Prefix: key }), options));
      let unattributed = 0;
      let aborted = 0;
      for (const upload of listed.Uploads ?? []) {
        if (upload.Key !== key || !upload.UploadId) continue;
        if (mine.has(upload.UploadId)) {
          await abortUpload(key, upload.UploadId, signal);
          mine.delete(upload.UploadId);
          aborted++;
        } else unattributed++;
      }
      if (unattributed > 0) {
        throw new CommanderError("outcome_unknown", "An upload of this key may have been abandoned: it cannot be told from another client's");
      }
      if (aborted > 0) return;
      // Nothing found proves nothing: ListMultipartUploads may show an upload late, or not yet. After a lost answer of
      // CreateMultipartUpload the cleanup is never proven by an empty list, whatever time has passed.
      throw new CommanderError("outcome_unknown", "An upload may have been started and abandoned; an empty list does not prove otherwise");
    },

    async mkdir(path, signal) {
      const granted = requireWrite("mkdir");
      const place = locate(path);
      if (place === null || place.leaf.kind !== "plain") throw new CommanderError("invalid_path", "Invalid resource path");
      if (await lookup(path, signal) !== null) throw new CommanderError("already_exists", "The directory exists");
      const key = place.parent + place.leaf.text + "/";
      try {
        await call(signal, true, (client, options) => client.send(new PutObjectCommand({
          Bucket: bucket, Key: key, Body: new Uint8Array(), ContentLength: 0, ContentType: MARKER_TYPE, Metadata: { commander: "1" },
          ...(granted.window ? {} : { IfNoneMatch: "*" }),
        }), options));
      } catch (error) {
        if (error instanceof CommanderError && error.code === "changed_since_plan") throw new CommanderError("already_exists", "The directory exists");
        throw error;
      }
    },

    async rename() {
      throw new CommanderError("unsupported", "The endpoint does not support rename", false, "capability_rename");
    },

    async remove(path, opts, signal) {
      requireWrite("remove");
      const place = locate(path);
      if (place === null) throw new CommanderError("permission_denied", "Cannot remove the root");
      if (opts.kind === "dir") {
        if (place.leaf.kind !== "plain") throw new CommanderError("unsupported", "This entry is read-only");
        const prefix = place.parent + place.leaf.text + "/";
        const listed = await call(signal, false, (client, options) =>
          client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: 2 }), options));
        const keys = (listed.Contents ?? []).map((item) => item.Key);
        if (keys.length === 0) throw new CommanderError("not_found", "Directory not found");
        // A marker that carries content is an object somebody stored, shown as a read-only other: never removed as a directory.
        if ((listed.Contents ?? []).some((item) => item.Key === prefix && (item.Size ?? 0) > 0)) throw new CommanderError("unsupported", "This entry is read-only");
        if (keys.some((key) => key !== prefix)) throw notEmpty();
        // Only the marker goes; an object of the same name beside it stays. Conditional on the very marker that was just seen
        // empty where the probe proved DELETE conditions: a replacement of it in between is not lost.
        const marker = (listed.Contents ?? []).find((item) => item.Key === prefix);
        const guard = access().conditionalDelete === true && marker?.ETag ? { IfMatch: marker.ETag } : {};
        await call(signal, true, (client, options) => client.send(new DeleteObjectCommand({ Bucket: bucket, Key: prefix, ...guard }), options));
        // Task 3c: S3 has no atomic "remove if empty". A child stored between the listing and the DELETE keeps the directory
        // (its prefix) alive; only the empty marker went, the child is never touched. Look again and report the refusal.
        // The marker is already gone: a failed look leaves the outcome open, not refused nor done.
        const after = await call(signal, false, (client, options) =>
          client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: 1 }), options))
          .catch(() => { throw new CommanderError("outcome_unknown", "The directory marker was removed; its contents are unconfirmed"); });
        if ((after.Contents ?? []).length > 0) throw notEmpty();
        return;
      }
      if (place.leaf.kind === "prefix") throw new CommanderError("unsupported", "This entry is read-only");
      const found = await lookup(path, signal);
      if (found === null) throw new CommanderError(opts.expect ? "changed_since_plan" : "not_found", opts.expect ? "The file changed" : "Not found");
      if (found.entry.kind !== "file" || found.key === null) throw new CommanderError("changed_since_plan", "The entry changed");
      if (opts.expect && !identityProven(found.entry, opts.expect)) throw new CommanderError("changed_since_plan", "The file changed");
      // Conditional only where the owner's probe proved the server honours it; elsewhere a change between the check and the
      // DELETE is lost (the window of this removal, shown as "conditional" in the matrix).
      const etag = found.entry.version;
      const conditional = access().conditionalDelete === true && etag !== undefined ? { IfMatch: etag } : {};
      await call(signal, true, (client, options) => client.send(new DeleteObjectCommand({ Bucket: bucket, Key: found.key!, ...conditional }), options));
    },

    requests: () => transportNow?.requests() ?? 0,
    close() { shutDown = true; transportNow?.close(); transportNow = null; opened = null; },
  };
  return provider;
}

