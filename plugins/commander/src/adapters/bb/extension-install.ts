import { createHash } from "node:crypto";
import {
  constants, createReadStream, createWriteStream, closeSync, fstatSync, lstatSync, openSync,
  opendirSync, readSync, readlinkSync, realpathSync,
} from "node:fs";
import { mkdir, symlink } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, posix, relative, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { extract } from "tar-stream";
import { openPromise, type Entry as ZipEntry } from "yauzl";
import { CommanderError, type ErrorReason } from "../../core/errors.ts";
import { pickBinary } from "../../core/extension/api-version.ts";
import { parseManifest, type ExtensionManifest } from "../../core/extension/manifest.ts";
import { checkoutExtension } from "./extension-git.ts";
import type { ExtensionSource, InstalledExtensionSource } from "../../core/wire/rpc.ts";

export const MAX_EXTENSION_FILES = 10_000;
export const MAX_EXTENSION_BYTES = 256 * 1024 * 1024;
// Account for archive headers, padding and extra fields separately from payload.
const MAX_ARCHIVE_BYTES = MAX_EXTENSION_BYTES + 32 * 1024 * 1024;
const MAX_DIRECTORIES = MAX_EXTENSION_FILES * 2;
const MANIFEST = "commander-extension.json";

type Kind = "file" | "directory" | "symlink";
type Entry = { path: string; kind: Kind; size: number; mode: number; target?: string; stamp?: string };
export type ExtensionFileDigest = { kind: "file" | "symlink"; sha256: string; executable: boolean; stamp: string };

function fail(message: string, reason?: ErrorReason): never {
  throw new CommanderError("invalid_archive", message, false, reason);
}

function packagePath(raw: string, kind: Kind): string {
  if (raw.startsWith("/") || /[\\:\u0000-\u001f\u007f]/.test(raw)) fail("Unsafe extension package path");
  const name = raw.replace(/^(?:\.\/)+/, "");
  const path = kind === "directory" ? name.replace(/\/$/, "") : name;
  if (kind === "directory" && (raw === "." || !path && raw.startsWith("./"))) return "";
  if (path.split("/").some((part) => !part || part === "." || part === ".."
    || process.platform === "win32" && (/[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))) {
    fail("Unsafe extension package path");
  }
  return path;
}

function checkLink(path: string, target: string): void {
  if (!target || target.startsWith("/") || /[\\:\u0000-\u001f\u007f]/.test(target)) fail("Unsafe extension symlink");
  const normalized = posix.normalize(posix.join(posix.dirname(path), target));
  if (normalized === ".." || normalized.startsWith("../")) fail("Extension symlink leaves the package");
}

const portableKey = (path: string) => path.normalize("NFC").toLowerCase();

class PackageIndex {
  constructor(private readonly validateTargets = true) {}

  readonly entries = new Map<string, Entry>();
  private readonly paths = new Map<string, { path: string; kind: Kind }>();
  private files = 0;
  private bytes = 0;
  private directories = 0;

  private reserve(path: string, kind: Kind) {
    const key = portableKey(path);
    const present = this.paths.get(key);
    if (present) {
      if (present.path !== path || present.kind !== kind) fail("Conflicting extension package path", "name_collision");
      return;
    }
    if (kind === "directory" && ++this.directories > MAX_DIRECTORIES) fail("Extension directory limit exceeded");
    this.paths.set(key, { path, kind });
  }

  add(entry: Entry): void {
    const { path, kind, size, target } = entry;
    if (!path) return;
    if (this.entries.has(path)) fail("Duplicate extension package path", "duplicate_name");
    const parts = path.split("/");
    for (let end = 1; end < parts.length; end++) this.reserve(parts.slice(0, end).join("/"), "directory");
    this.reserve(path, kind);
    if (kind !== "directory" && ++this.files > MAX_EXTENSION_FILES) fail("Extension file limit exceeded");
    if (!Number.isSafeInteger(size) || size < 0) fail("Invalid extension package size");
    this.bytes += size;
    if (this.bytes > MAX_EXTENSION_BYTES) fail("Extension byte limit exceeded");
    if (target !== undefined && this.validateTargets) checkLink(path, target);
    this.entries.set(path, entry);
  }

  private resolve(path: string): string {
    const pending = path.split("/").reverse();
    const resolved: string[] = [];
    let followed = 0;
    while (pending.length) {
      const part = pending.pop()!;
      if (!part || part === ".") continue;
      if (part === "..") {
        if (!resolved.length) fail("Extension symlink leaves the package");
        resolved.pop();
        continue;
      }
      const name = [...resolved, part].join("/");
      const entry = this.entries.get(name);
      if (entry?.kind === "symlink") {
        if (++followed > 40) fail("Extension symlink chain is too long or cyclic");
        pending.push(...entry.target!.split("/").reverse());
      } else {
        const kind = this.paths.get(portableKey(name));
        if (!kind || kind.path !== name || pending.length && kind.kind !== "directory") {
          fail("Extension link or entry target is missing");
        }
        resolved.push(part);
      }
    }
    return resolved.join("/");
  }

  validateLinks() {
    for (const entry of this.entries.values()) {
      if (entry.kind === "symlink") this.resolve(entry.path);
    }
  }

  executable(path: string): Entry {
    const entry = this.entries.get(this.resolve(path));
    if (!entry || entry.kind !== "file") fail("Extension entry file is missing");
    return entry;
  }
}

function readDirectory(root: string, signal?: AbortSignal, excludeGit = false, validateTargets = true): PackageIndex {
  if (!lstatSync(root).isDirectory()) fail("Extension source is not a directory");
  const index = new PackageIndex(validateTargets);
  const directories = [""];
  for (const dir of directories) {
    signal?.throwIfAborted();
    const directory = join(root, dir);
    if (realpathSync(directory) !== directory) fail("Extension source directory changed");
    const listing = opendirSync(directory);
    try {
      for (let item = listing.readSync(); item; item = listing.readSync()) {
        signal?.throwIfAborted();
        if (excludeGit && dir === "" && item.name === ".git") continue;
        const path = packagePath(posix.join(dir, item.name), item.isDirectory() ? "directory" : "file");
        const local = join(root, path);
        const stats = lstatSync(local, { bigint: true });
        const kind = stats.isSymbolicLink() ? "symlink" : stats.isDirectory() ? "directory" : "file";
        if (kind === "file" && (!stats.isFile() || stats.nlink !== 1n)) fail("Extension hardlink or special file");
        const target = kind === "symlink" ? readlinkSync(local) : undefined;
        const stamp = [stats.size, stats.mtimeNs, stats.ctimeNs, stats.ino, stats.dev, stats.mode].join(":");
        index.add({ path, kind, target, size: kind === "directory" ? 0 : Number(stats.size), mode: Number(stats.mode), stamp });
        if (kind === "directory") directories.push(path);
      }
    } finally {
      listing.closeSync();
    }
  }
  return index;
}

function bounded(max: number, exact = false): Transform {
  let remaining = max;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      remaining -= chunk.length;
      if (remaining < 0) callback(new Error("Extension byte limit exceeded or entry grew"));
      else callback(null, chunk);
    },
    flush(callback) {
      callback(exact && remaining !== 0 ? new CommanderError("invalid_archive", "Extension entry size changed", false, "size_mismatch") : undefined);
    },
  });
}

function openRegular(path: string, expected?: number): number {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || expected !== undefined && stat.size !== expected) {
      fail("Extension file changed or is a hardlink or special file");
    }
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function filePath(root: string, entry: Entry): string {
  const path = join(root, entry.path);
  if (realpathSync(dirname(path)) !== dirname(path)) fail("Extension source directory changed");
  return path;
}

function fileStream(root: string, entry: Entry): Readable {
  const path = filePath(root, entry);
  return createReadStream(path, { fd: openRegular(path, entry.size) });
}

async function collect(stream: Readable, expected: number, signal: AbortSignal): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    signal.throwIfAborted();
    size += chunk.length;
    if (size > expected) fail("Extension entry size changed", "size_mismatch");
    chunks.push(chunk);
  }
  if (size !== expected) fail("Extension entry size changed", "size_mismatch");
  return Buffer.concat(chunks, size);
}

export class ExtensionPlatformUnavailable extends CommanderError {
  constructor(readonly manifest: ExtensionManifest) {
    super("invalid_archive", "Extension package has no binary for this platform");
  }
}

function manifestFrom(bytes: Buffer, index: PackageIndex): ExtensionManifest {
  let json: unknown;
  try { json = JSON.parse(bytes.toString("utf8")); }
  catch { fail("Invalid extension manifest JSON"); }
  const parsed = parseManifest(json);
  if (!parsed.ok) fail(`Invalid extension manifest: ${parsed.detail}`);
  const { manifest } = parsed;
  const selected = manifest.entry.kind === "node" ? manifest.entry.main : pickBinary(manifest.entry, process.platform, process.arch);
  if (!selected) throw new ExtensionPlatformUnavailable(manifest);
  const entry = index.executable(posix.normalize(selected.replaceAll("\\", "/")));
  if (manifest.entry.kind === "native" && process.platform !== "win32" && !(entry.mode & 0o111)) {
    fail("Extension binary is not executable");
  }
  return manifest;
}

async function materialize(root: string, entry: Entry, signal: AbortSignal, body?: () => Readable | Promise<Readable>): Promise<void> {
  signal.throwIfAborted();
  if (!entry.path) return;
  const dest = join(root, entry.path);
  if (entry.kind === "directory") {
    await mkdir(dest, { recursive: true, mode: 0o700 });
    return;
  }
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
  if (entry.kind === "symlink") {
    await symlink(entry.target!, dest);
    return;
  }
  if (!body) fail("Extension archive entry has no content");
  const mode = entry.mode & 0o111 ? 0o700 : 0o600;
  signal.throwIfAborted();
  await pipeline(await body(), bounded(entry.size, true), createWriteStream(dest, { flags: "wx", mode }), { signal });
}

async function stageDirectory(source: string, dest: string, signal: AbortSignal, excludeGit: boolean) {
  if (!lstatSync(source).isDirectory()) fail("Extension source is not a directory");
  const path = realpathSync(source);
  const index = readDirectory(path, signal, excludeGit);
  const entry = index.entries.get(MANIFEST);
  if (entry?.kind !== "file") fail("Extension manifest is missing");
  index.validateLinks();
  const manifest = manifestFrom(await collect(fileStream(path, entry), entry.size, signal), index);
  for (const item of index.entries.values()) {
    await materialize(dest, item, signal, item.kind === "file" ? () => fileStream(path, item) : undefined);
  }
  return manifest;
}

async function readTar(path: string, signal: AbortSignal, visit: (entry: Entry, body: Readable) => Promise<void>) {
  const tar = extract();
  tar.on("entry", (header, source, next) => {
    async function handle() {
      const kind = header.type;
      if (kind !== "file" && kind !== "directory" && kind !== "symlink") throw new CommanderError("unsupported", "Extension archive contains a hardlink or special file", false, "unsupported_format");
      const bodySize = header.size ?? 0;
      if (kind !== "file" && bodySize !== 0) fail("Invalid extension archive entry size");
      const path = packagePath(header.name, kind);
      const target = kind === "symlink" ? header.linkname ?? "" : undefined;
      const size = target === undefined ? bodySize : Buffer.byteLength(target);
      const body = Readable.from(source, { objectMode: false });
      await visit({ path, kind, size, mode: header.mode ?? 0, target }, body);
      if (!body.readableEnded) {
        for await (const _chunk of body) signal.throwIfAborted();
      }
    }
    void handle().then(() => next(), (error: Error) => next(error));
  });
  await pipeline(createReadStream(path), createGunzip(), bounded(MAX_ARCHIVE_BYTES), tar, { signal });
}

async function stageTar(path: string, dest: string, signal: AbortSignal): Promise<ExtensionManifest> {
  const index = new PackageIndex();
  let bytes: Buffer | undefined;
  await readTar(path, signal, async (entry, body) => {
    index.add(entry);
    if (entry.path === MANIFEST && entry.kind === "file") bytes = await collect(body, entry.size, signal);
  });
  if (!bytes) fail("Extension manifest is missing");
  index.validateLinks();
  const manifest = manifestFrom(bytes, index);
  await readTar(path, signal, (entry, body) => materialize(dest, entry, signal, () => body));
  return manifest;
}

function zipEntry(raw: ZipEntry): Entry {
  const mode = raw.externalFileAttributes >>> 16;
  const type = mode & 0o170000;
  const kind = type === 0o120000 ? "symlink" : raw.fileName.endsWith("/") || type === 0o040000 ? "directory" : "file";
  if (type && type !== 0o100000 && type !== 0o040000 && type !== 0o120000) throw new CommanderError("unsupported", "Extension ZIP contains a special file", false, "unsupported_format");
  if (kind === "directory" && raw.uncompressedSize !== 0) fail("Invalid extension archive entry size");
  return { path: packagePath(raw.fileName, kind), kind, size: raw.uncompressedSize, mode };
}

async function stageZip(path: string, dest: string, signal: AbortSignal): Promise<ExtensionManifest> {
  const zip = await openPromise(path, { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true });
  try {
    const index = new PackageIndex();
    const entries = new Map<string, ZipEntry>();
    const offsets = new Set<number>();
    for await (const raw of zip.eachEntry()) {
      signal.throwIfAborted();
      if (offsets.has(raw.relativeOffsetOfLocalHeader)) fail("Extension ZIP repeats an entry offset");
      offsets.add(raw.relativeOffsetOfLocalHeader);
      const entry = zipEntry(raw);
      index.add(entry);
      if (entry.kind === "symlink") {
        // Symlink text is limited by the OS, regardless of compression ratio.
        if (entry.size > 4096) fail("Extension symlink target is too long");
        entry.target = (await collect(await zip.openReadStreamPromise(raw), entry.size, signal)).toString("utf8");
        checkLink(entry.path, entry.target);
      }
      entries.set(entry.path, raw);
    }
    const root = index.entries.get(MANIFEST);
    if (root?.kind !== "file") fail("Extension manifest is missing");
    index.validateLinks();
    const bytes = await collect(await zip.openReadStreamPromise(entries.get(MANIFEST)!), root.size, signal);
    const manifest = manifestFrom(bytes, index);
    for (const entry of index.entries.values()) {
      const body = entry.kind === "file" ? () => zip.openReadStreamPromise(entries.get(entry.path)!) : undefined;
      await materialize(dest, entry, signal, body);
    }
    return manifest;
  } finally {
    zip.close();
  }
}

export function extensionFileStamps(dir: string): Map<string, string> {
  const { index } = auditIndex(dir);
  const stamps = new Map<string, string>();
  for (const entry of index.entries.values()) {
    if (entry.kind !== "directory") stamps.set(entry.path, entry.stamp!);
  }
  return stamps;
}

function installedIndex(dir: string, signal?: AbortSignal) {
  if (!lstatSync(dir).isDirectory()) fail("Extension package is not a directory");
  const root = realpathSync(dir);
  const index = readDirectory(root, signal);
  index.validateLinks();
  return { root, index };
}

export function inspectExtensionPackage(dir: string, signal?: AbortSignal) {
  const { index, root } = installedIndex(dir, signal);
  const { hashes, bytes } = hashPackageFiles(root, index, signal);
  if (!bytes) fail("Extension manifest is missing");
  return { manifest: manifestFrom(bytes, index), hashes, manifestSha256: hashes.get(MANIFEST)!.sha256 };
}

function auditIndex(dir: string) {
  if (!lstatSync(dir).isDirectory()) fail("Extension package is not a directory");
  const root = realpathSync(dir);
  return { root, index: readDirectory(root, undefined, false, false) };
}

/** Hash link text and regular file contents even when the installed manifest or links are broken. */
export function auditExtensionFiles(dir: string) {
  const { root, index } = auditIndex(dir);
  return hashPackageFiles(root, index, undefined, false).hashes;
}

function hashPackageFiles(root: string, index: PackageIndex, signal?: AbortSignal, validate = true) {
  const hashes = new Map<string, ExtensionFileDigest>();
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let bytes: Buffer | undefined;
  for (const entry of index.entries.values()) {
    signal?.throwIfAborted();
    if (entry.kind === "directory") continue;
    const path = filePath(root, entry);
    const hash = createHash("sha256");
    if (entry.kind === "symlink") {
      if (validate) {
        const target = relative(root, realpathSync(path));
        if (target === ".." || target.startsWith(".." + sep) || isAbsolute(target)) fail("Extension symlink leaves the package");
      }
      hash.update(readlinkSync(path, { encoding: "buffer" }));
    } else {
      const fd = openRegular(path, entry.size);
      try {
        const manifestBytes = validate && entry.path === MANIFEST ? Buffer.allocUnsafe(entry.size) : undefined;
        let offset = 0;
        while (offset < entry.size) {
          signal?.throwIfAborted();
          const read = readSync(fd, buffer, 0, Math.min(buffer.length, entry.size - offset), null);
          if (!read) fail("Extension file size changed");
          const chunk = buffer.subarray(0, read);
          hash.update(chunk);
          if (manifestBytes) chunk.copy(manifestBytes, offset);
          offset += read;
        }
        if (fstatSync(fd).size !== entry.size) fail("Extension file size changed");
        if (manifestBytes) bytes = manifestBytes;
      } finally {
        closeSync(fd);
      }
    }
    hashes.set(entry.path, { kind: entry.kind, sha256: hash.digest("hex"), executable: !!(entry.mode & 0o111), stamp: entry.stamp! });
  }
  return { hashes, bytes };
}

/** Populate a private staging directory; the caller owns promotion and cleanup. */
export async function stageExtensionPackage(source: ExtensionSource, staging: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const dir = join(staging, "package");
  await mkdir(dir, { mode: 0o700 });
  let manifest: ExtensionManifest;
  let installedSource: InstalledExtensionSource = source;
  if (source.kind === "archive") {
    const suffix = extname(source.path).toLowerCase();
    if (suffix !== ".tgz" && suffix !== ".zip") fail("Expected a .tgz or .zip extension package");
    const archive = join(staging, "archive");
    const fd = openRegular(source.path);
    await pipeline(createReadStream(source.path, { fd }), bounded(MAX_ARCHIVE_BYTES), createWriteStream(archive, { mode: 0o600 }), { signal });
    try {
      manifest = suffix === ".tgz" ? await stageTar(archive, dir, signal) : await stageZip(archive, dir, signal);
    } catch (error) {
      if (signal.aborted || error instanceof CommanderError || !(error instanceof Error)) throw error;
      const message = error.message;
      if (/^(?:absolute path|invalid relative path|invalid characters in fileName)/i.test(message)) {
        fail("Unsafe extension ZIP entry path", "bad_range");
      }
      if (/too many bytes|not enough bytes|unexpected end of data|uncompressed size|unexpected end of file/i.test(message)) {
        fail("Extension archive entry size differs from its declaration", "size_mismatch");
      }
      if ((error as NodeJS.ErrnoException).code && !String((error as NodeJS.ErrnoException).code).startsWith("Z_")) throw error;
      fail("Invalid extension archive", suffix === ".tgz" ? "bad_tar" : "bad_zip");
    }
  } else if (source.kind === "git") {
    const checkout = join(staging, "checkout");
    installedSource = await checkoutExtension(source, checkout, signal, { files: MAX_EXTENSION_FILES, bytes: MAX_EXTENSION_BYTES });
    manifest = await stageDirectory(checkout, dir, signal, true);
  } else {
    manifest = await stageDirectory(source.path, dir, signal, false);
  }
  const inspected = inspectExtensionPackage(dir, signal);
  if (JSON.stringify(manifest) !== JSON.stringify(inspected.manifest)) fail("Extension manifest changed during installation");
  return { dir, source: installedSource, ...inspected };
}
