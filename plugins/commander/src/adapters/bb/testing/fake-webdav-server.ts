import { createHash } from "node:crypto";
import { IncomingMessage } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { makeSelfSigned } from "./self-signed.ts";

/**
 * An in-memory WebDAV server over HTTPS for the S28 tests: just enough of RFC 4918 for the provider (PROPFIND, PROPPATCH,
 * GET with Range, HEAD, PUT, MKCOL, MOVE, DELETE) and the three behaviours the audit measured on real servers (ADR 0003 §3.1):
 * `conditions: "honor"` (Apache: `If: <url> ([etag])` is checked against the target), `"always412"` (Go x/net/webdav, rclone:
 * ETags exist, every `If` is answered 412, `If-Match` is ignored) and `"ignore"` (a server that takes any condition and writes).
 * `etag: "none"` serves no ETag at all. It counts the credentials it received, so a test can prove none reached it.
 */
export interface FakeDavOptions {
  etag?: "strong" | "none";
  conditions?: "honor" | "always412" | "ignore";
  /** Keep the property `mtime-ns` written by PROPPATCH (Apache keeps dead properties). */
  deadProperties?: boolean;
  /** Honour `X-OC-Mtime` on PUT (rclone, Nextcloud). */
  ocMtime?: boolean;
  /** PUT with `If-None-Match: *` on an existing name: "honor" answers 412 (default), "ignore" overwrites (Go, rclone). */
  ifNoneMatch?: "honor" | "ignore";
  /** Serve weak ETags (`W/"…"`) always (true) or for this many milliseconds after a change, as Apache does (a number). */
  weakEtag?: boolean | number;
  /** Every ETag is this exact text (an invalid one: empty, unquoted), whatever the content. */
  rawEtag?: string | null;
  /** Setting a property gives the file another ETag (a server whose ETag covers its properties). */
  proppatchChangesEtag?: boolean;
  /** What the PROPFIND of `path` says as its ETag the `nth` time (1-based) the path is looked at; undefined: the usual one. */
  propfindEtag?: (path: string, nth: number) => string | null | undefined;
  /** A MOVE gives the moved file another ETag. */
  moveChangesEtag?: boolean;
  /** Rewrites every `href` of a PROPFIND answer (tests of hostile answers). */
  hrefMap?: (href: string) => string;
  /** The answer to a PUT carries an ETag (default true); Apache's does not. */
  putEtag?: boolean;
  /** A file's PROPFIND answer has no getcontentlength (an entry that is neither a file nor a directory to the provider). */
  omitLength?: boolean;
  /** Pads every PROPFIND answer with this many bytes of an XML comment. */
  padPropfind?: number;
  /** A GET sends its headers and three bytes, then the body stalls for good. */
  stallGetBody?: boolean;
  /** Every write is answered 403 (an account without write permission). */
  readOnly?: boolean;
  /** MOVE with `Overwrite: F` replaces an existing target anyway (a broken server). */
  ignoreOverwrite?: boolean;
  /** Answer a ranged GET with the whole body (some servers do). */
  ignoreRange?: boolean;
  /** Answer every request with this redirect (a `Location` URL). */
  redirectTo?: string;
  user?: string;
  password?: string;
}

interface Resource {
  kind: "file" | "dir";
  data: Buffer;
  mtimeMs: number;
  version: number;
  props: Map<string, string>;
  /** What this one resource says as its ETag from now on (a test's switch): text, or null for no ETag at all. */
  etagOverride?: string | null;
}

export interface FakeDavLog { method: string; path: string; headers: Record<string, string | undefined> }

export interface FakeDav {
  readonly port: number;
  readonly certPem: string;
  readonly pin: string;
  readonly user: string;
  readonly password: string;
  /** Requests received, in order (the Authorization value is not kept). */
  readonly log: FakeDavLog[];
  /** Requests that carried an Authorization header. */
  credentials(): number;
  /** Test access to the tree: a file's bytes or null. */
  read(path: string): Buffer | null;
  exists(path: string): boolean;
  /** Changes a file behind the provider's back (a foreign writer): new bytes, new ETag. */
  write(path: string, content: string): void;
  list(): string[];
  /** Replaces the file at the path by a new EMPTY file without any property (another writer's empty file). */
  replaceWithEmpty(path: string): void;
  /** From now on this path serves exactly this ETag (an invalid or weak one), or none with null. */
  setEtag(path: string, etag: string | null): void;
  /** The ETag the server serves for a path now, as written on the wire, or null. */
  etag(path: string): string | null;
  /** A dead property (`mtime-ns` by default) of a path, or null. */
  prop(path: string, name?: string): string | null;
  /** Replaces the entry at the path by an empty directory that holds this child file (a swap behind the client's back). */
  swapForDirectory(path: string, child: string): void;
  /** The next PUT body is cut after this many bytes and the connection is dropped. */
  dropNextPutAfter(bytes: number): void;
  /** The next request of this method is applied, then the connection is dropped without an answer. */
  loseNextAnswer(method: string): void;
  close(): Promise<void>;
}

const RFC1123 = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toUTCString();
const esc = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function startFakeDav(options: FakeDavOptions = {}): Promise<FakeDav> {
  const etagMode = options.etag ?? "strong";
  const conditions = options.conditions ?? "honor";
  const user = options.user ?? "dav-user";
  const password = options.password ?? "dav-fixture-secret";
  const identity = makeSelfSigned("dav.fixture.invalid");
  const tree = new Map<string, Resource>([["/", { kind: "dir", data: Buffer.alloc(0), mtimeMs: Date.now(), version: 1, props: new Map() }]]);
  const log: FakeDavLog[] = [];
  let credentialCount = 0;
  let dropPut: number | null = null;
  let loseAnswer: string | null = null;
  let counter = 1;
  const propfindCount = new Map<string, number>();

  // `options` is read live: a test may switch the ETag (weak, raw, none) after the staging and before the commit.
  const etagOf = (resource: Resource) => resource.etagOverride !== undefined ? resource.etagOverride : etagMode === "none" || options.rawEtag === null ? null : options.rawEtag !== undefined ? options.rawEtag
    : `${options.weakEtag === true || (typeof options.weakEtag === "number" && Date.now() - resource.mtimeMs < options.weakEtag) ? "W/" : ""}"${createHash("md5").update(resource.data).update(String(resource.version)).digest("hex").slice(0, 16)}"`;
  const parentOf = (path: string) => path === "/" ? null : path.replace(/\/[^/]*$/, "") || "/";
  const decode = (raw: string) => decodeURIComponent(raw.split("?")[0]).replace(/(.)\/+$/, "$1");
  const touch = (resource: Resource) => { resource.version = ++counter; resource.mtimeMs = Date.now(); };

  /**
   * Does the `If` header of the request fail? `If: ([e])` is about the request's own resource; `If: <url> ([e]) <url2> ([e2])` has
   * one list per named resource, and every list must hold for its resource (a tag matches the resource's current ETag).
   */
  const conditionFails = (request: IncomingMessage, resource: Resource | undefined): boolean => {
    const header = request.headers["if"] as string | undefined;
    if (header === undefined) return false;
    if (conditions === "ignore") return false;
    if (conditions === "always412") return true;
    const holds = (target: Resource | undefined, list: string) => {
      const current = target ? etagOf(target) : null;
      return [...list.matchAll(/\[([^\]]*)\]/g)].some((match) => match[1] === current);
    };
    const tagged = [...header.matchAll(/<([^>]+)>\s*\(([^)]*)\)/g)];
    if (tagged.length === 0) return !holds(resource, header);
    return tagged.some((group) => !holds(tree.get(decode(new URL(group[1]).pathname)), group[2]));
  };

  const server = https.createServer({ key: identity.key, cert: identity.cert }, async (request, response) => {
    const path = decode(request.url ?? "/");
    const method = request.method ?? "GET";
    log.push({ method, path, headers: { depth: request.headers["depth"] as string | undefined, overwrite: request.headers["overwrite"] as string | undefined, if: request.headers["if"] as string | undefined, destination: request.headers["destination"] as string | undefined, ifNoneMatch: request.headers["if-none-match"] as string | undefined } });
    if (request.headers["authorization"] !== undefined) credentialCount++;
    const chunks: Buffer[] = [];
    let received = 0;
    // A cut is armed for the next PUT that carries a body; an empty PUT leaves it armed.
    const cut = method === "PUT" ? dropPut : null;
    for await (const chunk of request) {
      chunks.push(chunk as Buffer);
      received += (chunk as Buffer).length;
      if (cut !== null && received >= cut) { dropPut = null; request.socket.destroy(); return; }
    }
    const body = Buffer.concat(chunks);
    const finish = (status: number, headers: Record<string, string> = {}, text: string | Buffer = "") => {
      if (loseAnswer === method) { loseAnswer = null; request.socket.destroy(); return; }
      response.writeHead(status, { "content-length": String(Buffer.byteLength(text)), server: "FakeDav/1", ...headers });
      response.end(method === "HEAD" ? undefined : text);
    };
    if (options.redirectTo) { finish(307, { location: options.redirectTo + request.url }); return; }
    const expected = "Basic " + Buffer.from(`${user}:${password}`).toString("base64");
    if (request.headers["authorization"] !== expected) { finish(401, { "www-authenticate": 'Basic realm="fake"' }); return; }

    if (options.readOnly && ["PUT", "MKCOL", "MOVE", "DELETE", "PROPPATCH"].includes(method)) { finish(403); return; }
    const resource = tree.get(path);
    const parentPath = parentOf(path);
    const parentOk = parentPath === null || tree.get(parentPath)?.kind === "dir";
    const etagHeader = (item: Resource): Record<string, string> => { const tag = etagOf(item); return tag === null ? {} : { etag: tag }; };

    const propResponse = (href: string, item: Resource) => {
      const looked = (propfindCount.get(href) ?? 0) + 1;
      propfindCount.set(href, looked);
      const dead = options.deadProperties ? [...item.props].map(([name, value]) => `<c:${name} xmlns:c="urn:commander:v1">${esc(value)}</c:${name}>`).join("") : "";
      const said = options.propfindEtag?.(href.replace(/\/$/, ""), looked);
      const tag = said !== undefined ? said : etagOf(item);
      return `<D:response><D:href>${esc((options.hrefMap ?? ((value: string) => value))(href.split("/").map(encodeURIComponent).join("/") || "/"))}</D:href><D:propstat><D:prop>`
        + `<D:resourcetype>${item.kind === "dir" ? "<D:collection/>" : ""}</D:resourcetype>`
        + (item.kind === "file" && !options.omitLength ? `<D:getcontentlength>${item.data.length}</D:getcontentlength>` : "")
        + `<D:getlastmodified>${RFC1123(item.mtimeMs)}</D:getlastmodified>${tag ? `<D:getetag>${tag}</D:getetag>` : ""}${dead}`
        + `</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
    };

    switch (method) {
      case "OPTIONS": finish(200, { dav: "1", allow: "OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, MOVE" }); return;
      case "PROPFIND": {
        if (!resource) { finish(404); return; }
        const depth = request.headers["depth"] === "0" ? 0 : 1;
        const items: string[] = [propResponse(path === "/" ? "/" : path + (resource.kind === "dir" ? "/" : ""), resource)];
        if (depth === 1 && resource.kind === "dir") {
          const prefix = path === "/" ? "/" : path + "/";
          for (const [key, item] of [...tree].sort(([a], [b]) => (a < b ? -1 : 1))) {
            if (key === path || !key.startsWith(prefix) || key.slice(prefix.length).includes("/")) continue;
            items.push(propResponse(key + (item.kind === "dir" ? "/" : ""), item));
          }
        }
        finish(207, { "content-type": 'application/xml; charset="utf-8"' }, `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:">${items.join("")}</D:multistatus>${options.padPropfind ? `<!--${"x".repeat(options.padPropfind)}-->` : ""}`);
        return;
      }
      case "PROPPATCH": {
        if (!resource) { finish(404); return; }
        const text = body.toString();
        const setPart = /<(?:\w+:)?set>([\s\S]*?)<\/(?:\w+:)?set>/.exec(text)?.[1] ?? "";
        const removePart = /<(?:\w+:)?remove>([\s\S]*?)<\/(?:\w+:)?remove>/.exec(text)?.[1] ?? "";
        const sets = [...setPart.matchAll(/<(?:\w+:)?(mtime-ns|secret)[^>]*>([^<]*)<\/(?:\w+:)?\1>/g)];
        const removes = [...removePart.matchAll(/<(?:\w+:)?(mtime-ns|secret)\b/g)];
        if (!options.deadProperties || (sets.length === 0 && removes.length === 0)) { finish(403); return; }
        if (conditionFails(request, resource)) { finish(412); return; }
        for (const found of sets) resource.props.set(found[1], found[2]);
        for (const found of removes) resource.props.delete(found[1]);
        if (options.proppatchChangesEtag) touch(resource);
        finish(207, { "content-type": "application/xml" }, `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>${esc(path)}</D:href><D:propstat><D:prop><c:mtime-ns xmlns:c="urn:commander:v1"/></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`);
        return;
      }
      case "HEAD":
      case "GET": {
        if (!resource || resource.kind !== "file") { finish(resource ? 405 : 404); return; }
        if (options.stallGetBody) {
          response.writeHead(200, { "content-length": String(resource.data.length + 100), ...etagHeader(resource) });
          response.write(resource.data.subarray(0, 3));
          return;
        }
        const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers["range"] ?? "");
        if (range && !options.ignoreRange) {
          const start = Number(range[1]);
          if (start >= resource.data.length) { finish(416, { "content-range": `bytes */${resource.data.length}` }); return; }
          const end = Math.min(range[2] === "" ? resource.data.length - 1 : Number(range[2]), resource.data.length - 1);
          finish(206, { "content-range": `bytes ${start}-${end}/${resource.data.length}`, "last-modified": RFC1123(resource.mtimeMs), ...etagHeader(resource) }, resource.data.subarray(start, end + 1));
          return;
        }
        finish(200, { "last-modified": RFC1123(resource.mtimeMs), ...etagHeader(resource) }, resource.data);
        return;
      }
      case "PUT": {
        if (!parentOk) { finish(409); return; }
        if (resource?.kind === "dir") { finish(405); return; }
        if (conditionFails(request, resource)) { finish(412); return; }
        if (resource && request.headers["if-none-match"] === "*" && (options.ifNoneMatch ?? "honor") === "honor") { finish(412); return; }
        const created = resource === undefined;
        const item: Resource = resource ?? { kind: "file", data: Buffer.alloc(0), mtimeMs: 0, version: 0, props: new Map() };
        item.data = body;
        touch(item);
        const oc = request.headers["x-oc-mtime"];
        if (options.ocMtime && typeof oc === "string" && /^\d+$/.test(oc)) item.mtimeMs = Number(oc) * 1000;
        tree.set(path, item);
        finish(created ? 201 : 204, options.putEtag === false ? {} : etagHeader(item));
        return;
      }
      case "MKCOL": {
        if (resource) { finish(405); return; }
        if (!parentOk) { finish(409); return; }
        tree.set(path, { kind: "dir", data: Buffer.alloc(0), mtimeMs: Date.now(), version: ++counter, props: new Map() });
        finish(201);
        return;
      }
      case "MOVE": {
        if (!resource) { finish(404); return; }
        const destination = request.headers["destination"];
        if (typeof destination !== "string") { finish(400); return; }
        const target = decode(new URL(destination).pathname);
        const targetParent = parentOf(target);
        if (targetParent === null || tree.get(targetParent)?.kind !== "dir") { finish(409); return; }
        const existing = tree.get(target);
        if (existing && request.headers["overwrite"] === "F" && !options.ignoreOverwrite) { finish(412); return; }
        if (conditionFails(request, existing)) { finish(412); return; }
        for (const key of [...tree.keys()]) {
          if (key === path || key.startsWith(path + "/")) {
            const moved = tree.get(key)!;
            tree.delete(key);
            if (options.moveChangesEtag) touch(moved);
            tree.set(target + key.slice(path.length), moved);
          }
        }
        finish(existing ? 204 : 201);
        return;
      }
      case "DELETE": {
        if (!resource || path === "/") { finish(path === "/" ? 403 : 404); return; }
        if (conditionFails(request, resource)) { finish(412); return; }
        for (const key of [...tree.keys()]) if (key === path || key.startsWith(path + "/")) tree.delete(key);
        finish(204);
        return;
      }
      default: finish(405);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const sockets = new Set<{ destroy(): void }>();
  server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  return {
    port: (server.address() as AddressInfo).port, certPem: identity.cert, pin: identity.pin, user, password, log,
    credentials: () => credentialCount,
    read: (path) => (tree.get(path)?.kind === "file" ? tree.get(path)!.data : null),
    exists: (path) => tree.has(path),
    write(path, content) {
      const item = tree.get(path) ?? { kind: "file" as const, data: Buffer.alloc(0), mtimeMs: 0, version: 0, props: new Map<string, string>() };
      item.data = Buffer.from(content);
      touch(item);
      tree.set(path, item);
    },
    list: () => [...tree.keys()].filter((key) => key !== "/").sort(),
    prop: (path, name = "mtime-ns") => tree.get(path)?.props.get(name) ?? null,
    setEtag(path, etag) { const resource = tree.get(path); if (resource) resource.etagOverride = etag; },
    replaceWithEmpty(path) { tree.set(path, { kind: "file", data: Buffer.alloc(0), mtimeMs: Date.now(), version: ++counter, props: new Map() }); },
    etag: (path) => { const item = tree.get(path); return item ? etagOf(item) : null; },
    swapForDirectory(path, child) {
      tree.set(path, { kind: "dir", data: Buffer.alloc(0), mtimeMs: Date.now(), version: ++counter, props: new Map() });
      tree.set(`${path}/${child}`, { kind: "file", data: Buffer.from("precious"), mtimeMs: Date.now(), version: ++counter, props: new Map() });
    },
    dropNextPutAfter(bytes) { dropPut = bytes; },
    loseNextAnswer(method) { loseAnswer = method; },
    close: () => new Promise<void>((resolve) => { for (const socket of sockets) socket.destroy(); server.close(() => resolve()); }),
  };
}
