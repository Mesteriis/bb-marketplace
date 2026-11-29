import { createHash } from "node:crypto";
import https from "node:https";
import http from "node:http";
import type net from "node:net";
import { fingerprintOf } from "./fake-tls-server.ts";
import { makeSelfSigned } from "./self-signed.ts";

/**
 * An in-memory S3 server over HTTPS on 127.0.0.1 for the provider's unit tests (S27): path-style buckets, ListObjectsV2
 * with a delimiter and continuation tokens, GET with Range and If-Match, HEAD, PUT and multipart with conditions,
 * DELETE (which, like MinIO and Garage, ignores conditions), ListMultipartUploads, GetBucketVersioning. It does not
 * check signatures: it records whether a request carried credentials, so a test can prove none went where they must not.
 */
export interface FakeS3Options {
  bucket?: string;
  /** "honored": If-None-Match and If-Match on PUT and Complete work (MinIO); "ignored": the write goes through (Garage). */
  conditions?: "honored" | "ignored";
  server?: string;
  versioning?: "Enabled" | "Suspended" | null;
  /** A server whose PutObject answer carries no ETag header. */
  omitPutEtag?: boolean;
  /** A server that does not keep user metadata (x-amz-meta-*): nothing written with an object comes back. */
  dropMetadata?: boolean;
  /** A server that keeps metadata of a single PutObject but not of an upload in parts. */
  dropMultipartMetadata?: boolean;
  /** A server that ignores `Range` answers 200 with the whole object. */
  ignoreRange?: boolean;
  /** A server that answers every range with 206 and the first byte, claiming `bytes 0-0/<size>`. */
  lieRange?: boolean;
  /** "honored": DELETE with If-Match that does not match answers 412 and keeps the object (AWS); default "ignored" (MinIO, Garage). */
  deleteConditions?: "honored" | "ignored";
  /** "http" serves plain HTTP (a downgrade target for redirect tests). */
  scheme?: "https" | "http";
  /** Every request starts here; return a status and headers to answer with that instead of serving it. */
  intercept?(request: S3Request): { status: number; headers?: Record<string, string>; body?: string } | undefined;
  /** "drop-before": close the connection without applying the request; "drop-after": apply it, then close without a reply. */
  fault?(request: S3Request): "drop-before" | "drop-after" | undefined;
}

export interface S3Request { method: string; path: string; query: URLSearchParams; headers: http.IncomingHttpHeaders }
export interface LoggedRequest { method: string; path: string; search: string; authorization: boolean; host: string | undefined }

interface StoredObject { body: Buffer; etag: string; modified: Date; meta: Record<string, string> }
interface Upload { key: string; meta: Record<string, string>; parts: Map<number, { body: Buffer; etag: string }>; initiated: Date }

export interface FakeS3 {
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly bucket: string;
  readonly certPem: string;
  readonly pin: string;
  readonly requests: LoggedRequest[];
  readonly objects: Map<string, StoredObject>;
  readonly uploads: Map<string, Upload>;
  put(key: string, content: string, meta?: Record<string, string>): string;
  body(key: string): string | undefined;
  /** Responses the client closed before they were complete. */
  readonly earlyClosed: number;
  clearRequests(): void;
  close(): Promise<void>;
}

const md5 = (buffer: Buffer) => createHash("md5").update(buffer).digest();
const quote = (hex: string) => `"${hex}"`;
const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function startFakeS3(options: FakeS3Options = {}): Promise<FakeS3> {
  const bucket = options.bucket ?? "bucket";
  const conditions = options.conditions ?? "honored";
  const objects = new Map<string, StoredObject>();
  const uploads = new Map<string, Upload>();
  const requests: LoggedRequest[] = [];
  const sockets = new Set<net.Socket>();
  let uploadCounter = 0;
  let earlyClosed = 0;

  function store(key: string, body: Buffer, meta: Record<string, string>, etag?: string): StoredObject {
    const object = { body, etag: etag ?? quote(md5(body).toString("hex")), modified: new Date(), meta };
    objects.set(key, object);
    return object;
  }

  function metaOf(headers: http.IncomingHttpHeaders): Record<string, string> {
    const meta: Record<string, string> = {};
    if (options.dropMetadata) return meta;
    for (const [name, value] of Object.entries(headers)) {
      if (name.startsWith("x-amz-meta-") && typeof value === "string") meta[name.slice("x-amz-meta-".length)] = value;
    }
    return meta;
  }

  /** Items of a listing in key order: objects and, with a delimiter, common prefixes; resumes after a token. */
  function listing(prefix: string, delimiter: string | null, max: number, token: string | null) {
    const resume = token === null ? null : Buffer.from(token, "base64").toString("utf8");
    const keys = [...objects.keys()].filter((key) => key.startsWith(prefix)).sort();
    const items: ({ prefix: string } | { key: string })[] = [];
    let truncated = false;
    let lastPrefix: string | null = null;
    for (const key of keys) {
      if (resume !== null) {
        if (resume.startsWith("k:") && key <= resume.slice(2)) continue;
        if (resume.startsWith("p:") && (key < resume.slice(2) || key.startsWith(resume.slice(2)))) continue;
      }
      const rest = key.slice(prefix.length);
      const cut = delimiter === null ? -1 : rest.indexOf(delimiter);
      if (cut >= 0) {
        const common = prefix + rest.slice(0, cut + 1);
        if (common === lastPrefix) continue;
        if (items.length === max) { truncated = true; break; }
        lastPrefix = common;
        items.push({ prefix: common });
      } else {
        if (items.length === max) { truncated = true; break; }
        items.push({ key });
      }
    }
    const last = items.at(-1);
    const next = truncated && last ? Buffer.from("prefix" in last ? "p:" + last.prefix : "k:" + last.key).toString("base64") : null;
    return { items, truncated, next };
  }

  function condition(request: S3Request, key: string): "ok" | "failed" {
    if (conditions === "ignored") return "ok";
    const existing = objects.get(key);
    const none = request.headers["if-none-match"];
    if (none === "*" && existing) return "failed";
    const match = request.headers["if-match"];
    if (typeof match === "string" && (!existing || existing.etag !== match)) return "failed";
    return "ok";
  }

  function respond(response: http.ServerResponse, status: number, body = "", headers: Record<string, string> = {}) {
    response.writeHead(status, { "content-length": String(Buffer.byteLength(body)), server: options.server ?? "FakeS3/1", ...headers });
    response.end(body);
  }
  const fail = (response: http.ServerResponse, status: number, code: string) =>
    respond(response, status, `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`, { "content-type": "application/xml" });

  function objectHeaders(object: StoredObject): Record<string, string> {
    return {
      etag: object.etag, "last-modified": object.modified.toUTCString(), "accept-ranges": "bytes",
      ...Object.fromEntries(Object.entries(object.meta).map(([name, value]) => [`x-amz-meta-${name}`, value])),
    };
  }

  async function handle(raw: http.IncomingMessage, response: http.ServerResponse) {
    // The raw target: a URL parser would resolve "." and ".." segments, which a key may contain.
    const [rawPath, rawQuery = ""] = (raw.url ?? "/").split("?");
    const request: S3Request = { method: raw.method ?? "GET", path: decodeURIComponent(rawPath), query: new URLSearchParams(rawQuery), headers: raw.headers };
    requests.push({
      method: request.method, path: request.path, search: rawQuery ? "?" + rawQuery : "", authorization: raw.headers.authorization !== undefined,
      host: raw.headers.host,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of raw) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const fault = options.fault?.(request);
    if (fault === "drop-before") { raw.socket.destroy(); return; }
    const intercepted = options.intercept?.(request);
    if (intercepted) { respond(response, intercepted.status, intercepted.body ?? "", intercepted.headers); return; }
    const slash = request.path.indexOf("/", 1);
    const name = slash < 0 ? request.path.slice(1) : request.path.slice(1, slash);
    const key = slash < 0 ? "" : request.path.slice(slash + 1);
    if (name !== bucket) { fail(response, 404, "NoSuchBucket"); return; }
    const dropAfter = fault === "drop-after";
    const end = (status: number, text = "", headers: Record<string, string> = {}) => {
      if (dropAfter) { raw.socket.destroy(); return; }
      respond(response, status, text, headers);
    };
    const { query, method } = request;

    if (key === "") {
      if (method === "HEAD") { end(200); return; }
      if (method === "GET" && query.has("versioning")) {
        end(200, `<VersioningConfiguration>${options.versioning ? `<Status>${options.versioning}</Status>` : ""}</VersioningConfiguration>`, { "content-type": "application/xml" });
        return;
      }
      if (method === "GET" && query.has("uploads")) {
        const prefix = query.get("prefix") ?? "";
        const entries = [...uploads.entries()].filter(([, upload]) => upload.key.startsWith(prefix))
          .map(([id, upload]) => `<Upload><Key>${xml(upload.key)}</Key><UploadId>${id}</UploadId><Initiated>${upload.initiated.toISOString()}</Initiated></Upload>`);
        end(200, `<ListMultipartUploadsResult><Bucket>${bucket}</Bucket><IsTruncated>false</IsTruncated>${entries.join("")}</ListMultipartUploadsResult>`, { "content-type": "application/xml" });
        return;
      }
      if (method === "GET") {
        const max = Math.min(Number(query.get("max-keys") ?? 1000), 1000);
        const { items, truncated, next } = listing(query.get("prefix") ?? "", query.get("delimiter"), max, query.get("continuation-token"));
        const contents = items.flatMap((item) => {
          if (!("key" in item)) return [];
          const object = objects.get(item.key)!;
          return [`<Contents><Key>${xml(item.key)}</Key><LastModified>${object.modified.toISOString()}</LastModified><ETag>${xml(object.etag)}</ETag><Size>${object.body.length}</Size></Contents>`];
        });
        const prefixes = items.flatMap((item) => "prefix" in item ? [`<CommonPrefixes><Prefix>${xml(item.prefix)}</Prefix></CommonPrefixes>`] : []);
        end(200, `<?xml version="1.0"?><ListBucketResult><Name>${bucket}</Name><KeyCount>${items.length}</KeyCount><MaxKeys>${max}</MaxKeys><IsTruncated>${truncated}</IsTruncated>${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ""}${contents.join("")}${prefixes.join("")}</ListBucketResult>`, { "content-type": "application/xml" });
        return;
      }
      fail(response, 405, "MethodNotAllowed");
      return;
    }

    if (method === "POST" && query.has("uploads")) {
      const id = `upload-${++uploadCounter}`;
      uploads.set(id, { key, meta: options.dropMultipartMetadata ? {} : metaOf(raw.headers), parts: new Map(), initiated: new Date() });
      end(200, `<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${xml(key)}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`, { "content-type": "application/xml" });
      return;
    }
    if (method === "PUT" && query.has("uploadId")) {
      const upload = uploads.get(query.get("uploadId")!);
      if (!upload) { fail(response, 404, "NoSuchUpload"); return; }
      const etag = quote(md5(body).toString("hex"));
      upload.parts.set(Number(query.get("partNumber")), { body, etag });
      end(200, "", { etag });
      return;
    }
    if (method === "POST" && query.has("uploadId")) {
      const id = query.get("uploadId")!;
      const upload = uploads.get(id);
      if (!upload) { fail(response, 404, "NoSuchUpload"); return; }
      const wanted = [...body.toString("utf8").matchAll(/<Part>([\s\S]*?)<\/Part>/g)].map((block) => ({
        number: Number(/<PartNumber>(\d+)<\/PartNumber>/.exec(block[1])?.[1]),
        etag: (/<ETag>([^<]*)<\/ETag>/.exec(block[1])?.[1] ?? "").replace(/&quot;/g, '"'),
      }));
      const parts = wanted.map(({ number, etag }) => ({ part: upload.parts.get(number), etag }));
      if (parts.length === 0 || parts.some(({ part, etag }) => !part || part.etag !== etag)) { fail(response, 400, "InvalidPart"); return; }
      if (condition(request, key) === "failed") { fail(response, 412, "PreconditionFailed"); return; }
      const content = Buffer.concat(parts.map(({ part }) => part!.body));
      const etag = quote(createHash("md5").update(Buffer.concat(parts.map(({ part }) => md5(part!.body)))).digest("hex") + `-${parts.length}`);
      store(key, content, upload.meta, etag);
      uploads.delete(id);
      end(200, `<CompleteMultipartUploadResult><Key>${xml(key)}</Key><ETag>${xml(etag)}</ETag></CompleteMultipartUploadResult>`, { "content-type": "application/xml" });
      return;
    }
    if (method === "DELETE" && query.has("uploadId")) {
      if (!uploads.delete(query.get("uploadId")!)) { fail(response, 404, "NoSuchUpload"); return; }
      end(204);
      return;
    }
    if (method === "PUT") {
      if (condition(request, key) === "failed") { fail(response, 412, "PreconditionFailed"); return; }
      const sha = raw.headers["x-amz-checksum-sha256"];
      if (typeof sha === "string" && createHash("sha256").update(body).digest("base64") !== sha) { fail(response, 400, "BadDigest"); return; }
      const object = store(key, body, metaOf(raw.headers));
      end(200, "", options.omitPutEtag ? {} : { etag: object.etag });
      return;
    }
    if (method === "DELETE") {
      const match = raw.headers["if-match"];
      if (options.deleteConditions === "honored" && typeof match === "string" && objects.get(key)?.etag !== match) { fail(response, 412, "PreconditionFailed"); return; }
      objects.delete(key);
      end(204);
      return;
    }
    if (method === "GET" || method === "HEAD") {
      const object = objects.get(key);
      if (!object) { fail(response, 404, "NoSuchKey"); return; }
      const match = raw.headers["if-match"];
      if (typeof match === "string" && match !== object.etag) { fail(response, 412, "PreconditionFailed"); return; }
      const range = options.ignoreRange ? null : /^bytes=(\d+)-(\d*)$/.exec(String(raw.headers.range ?? ""));
      if (method === "HEAD") {
        end(200, "", { ...objectHeaders(object), "content-length": String(object.body.length) });
        return;
      }
      if (range && options.lieRange) {
        response.writeHead(206, { ...objectHeaders(object), "content-length": "1", "content-range": `bytes 0-0/${object.body.length}` });
        response.end(object.body.subarray(0, 1));
        return;
      }
      if (range) {
        const start = Number(range[1]);
        if (start >= object.body.length) { fail(response, 416, "InvalidRange"); return; }
        const last = Math.min(range[2] === "" ? object.body.length - 1 : Number(range[2]), object.body.length - 1);
        const slice = object.body.subarray(start, last + 1);
        if (dropAfter) { raw.socket.destroy(); return; }
        response.writeHead(206, { ...objectHeaders(object), "content-length": String(slice.length), "content-range": `bytes ${start}-${last}/${object.body.length}`, server: options.server ?? "FakeS3/1" });
        response.end(slice);
        return;
      }
      if (dropAfter) { raw.socket.destroy(); return; }
      response.writeHead(200, { ...objectHeaders(object), "content-length": String(object.body.length), server: options.server ?? "FakeS3/1" });
      response.on("close", () => { if (!response.writableFinished) earlyClosed++; });
      // In 64 KiB pieces, so a client that stops reading can be seen to have stopped.
      let sent = 0;
      const pump = () => {
        while (sent < object.body.length) {
          const piece = object.body.subarray(sent, sent + 65536);
          sent += piece.length;
          if (!response.write(piece)) { response.once("drain", pump); return; }
        }
        response.end();
      };
      pump();
      return;
    }
    fail(response, 405, "MethodNotAllowed");
  }

  let certPem = "";
  let keyPem = "";
  if ((options.scheme ?? "https") === "https") {
    const identity = makeSelfSigned("s3.fixture.invalid");
    certPem = identity.cert;
    keyPem = identity.key;
  }
  const listener = (raw: http.IncomingMessage, response: http.ServerResponse) => {
    void handle(raw, response).catch(() => { response.destroy(); });
  };
  const server = (options.scheme ?? "https") === "https" ? https.createServer({ key: keyPem, cert: certPem }, listener) : http.createServer(listener);
  server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  return {
    host: "127.0.0.1", port, bucket, certPem, pin: certPem ? fingerprintOf(certPem) : "", requests, objects, uploads,
    put(key, content, meta = {}) { return store(key, Buffer.from(content), meta).etag; },
    body: (key) => objects.get(key)?.body.toString("utf8"),
    get earlyClosed() { return earlyClosed; },
    clearRequests: () => { requests.length = 0; },
    close: () => new Promise<void>((resolve) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    }),
  };
}
