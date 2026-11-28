// Conditional publication on S3-compatible servers: PutObject AND CompleteMultipartUpload, fresh and stale version.
// After every refusal the target content is read back. Env: S23_DIR (creds.env, garage-key.txt), MINIO_PASS.
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, CopyObjectCommand, CreateBucketCommand,
  CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand, ListMultipartUploadsCommand, GetBucketVersioningCommand } from "@aws-sdk/client-s3";
import fs from "node:fs";
const dir = process.env.S23_DIR; const kt = fs.readFileSync(`${dir}/garage-key.txt`, "utf8");
const servers = {
  minio: { endpoint: "http://127.0.0.1:19000", region: "us-east-1", bucket: "s23cond" + Date.now(), credentials: { accessKeyId: "s23admin", secretAccessKey: process.env.MINIO_PASS } },
  garage: { endpoint: "http://127.0.0.1:19003", region: "garage", bucket: "s23b", credentials: { accessKeyId: /Key ID: (\S+)/.exec(kt)[1], secretAccessKey: /Secret key: (\S+)/.exec(kt)[1] } },
};
const status = (e) => (e.$metadata?.httpStatusCode ?? "-") + " " + e.name;
for (const [name, t] of Object.entries(servers)) {
  const s3 = new S3Client({ endpoint: t.endpoint, region: t.region, forcePathStyle: true, credentials: t.credentials });
  const B = t.bucket; if (name === "minio") await s3.send(new CreateBucketCommand({ Bucket: B }));
  const row = {}; const note = (k, v) => { row[k] = v; console.log("  ", name, k, "=>", String(v).slice(0, 90)); };
  const body = async (k) => Buffer.from(await (await s3.send(new GetObjectCommand({ Bucket: B, Key: k }))).Body.transformToByteArray()).toString();
  const call = async (f) => { try { await f(); return "200"; } catch (e) { return status(e); } };
  note("versioning", (await s3.send(new GetBucketVersioningCommand({ Bucket: B })).then(r => r.Status ?? "unversioned", e => status(e))));
  // single PutObject
  let k = "put-inm"; const p0 = await s3.send(new PutObjectCommand({ Bucket: B, Key: k, Body: "v1" }));
  note("PutObject If-None-Match:* existing", await call(() => s3.send(new PutObjectCommand({ Bucket: B, Key: k, Body: "v2", IfNoneMatch: "*" }))) + " content=" + await body(k));
  k = "put-im"; const p1 = await s3.send(new PutObjectCommand({ Bucket: B, Key: k, Body: "v1" }));
  note("PutObject If-Match stale", await call(() => s3.send(new PutObjectCommand({ Bucket: B, Key: k, Body: "v2", IfMatch: '"stale"' }))) + " content=" + await body(k));
  note("PutObject If-Match fresh", await call(() => s3.send(new PutObjectCommand({ Bucket: B, Key: k, Body: "v3", IfMatch: p1.ETag }))) + " content=" + await body(k));
  // multipart complete
  const mp = async (key, tag) => { const { UploadId } = await s3.send(new CreateMultipartUploadCommand({ Bucket: B, Key: key })); const parts = [];
    for (let i = 1; i <= 2; i++) { const r = await s3.send(new UploadPartCommand({ Bucket: B, Key: key, UploadId, PartNumber: i, Body: i < 2 ? Buffer.alloc(5 * 1024 * 1024, tag) : Buffer.from("t") })); parts.push({ PartNumber: i, ETag: r.ETag }); } return { UploadId, parts }; };
  const complete = (key, m, cond) => s3.send(new CompleteMultipartUploadCommand({ Bucket: B, Key: key, UploadId: m.UploadId, MultipartUpload: { Parts: m.parts }, ...cond }));
  const first = await mp("mp", 1); await complete("mp", first, { IfNoneMatch: "*" }); const e1 = (await s3.send(new HeadObjectCommand({ Bucket: B, Key: "mp" }))).ETag;
  const m2 = await mp("mp", 2); note("Complete If-None-Match:* existing", await call(() => complete("mp", m2, { IfNoneMatch: "*" })) + " etag_changed=" + ((await s3.send(new HeadObjectCommand({ Bucket: B, Key: "mp" }))).ETag !== e1));
  const m3 = await mp("mp", 3); note("Complete If-Match stale", await call(() => complete("mp", m3, { IfMatch: '"stale"' })) + " etag_changed=" + ((await s3.send(new HeadObjectCommand({ Bucket: B, Key: "mp" }))).ETag !== e1));
  const e2 = (await s3.send(new HeadObjectCommand({ Bucket: B, Key: "mp" }))).ETag; const m4 = await mp("mp", 4);
  note("Complete If-Match fresh", await call(() => complete("mp", m4, { IfMatch: e2 })) + " etag_changed=" + ((await s3.send(new HeadObjectCommand({ Bucket: B, Key: "mp" }))).ETag !== e2));
  for (const m of [m2, m3, m4]) await s3.send(new AbortMultipartUploadCommand({ Bucket: B, Key: "mp", UploadId: m.UploadId })).catch(() => {});
  note("uploads left after cleanup", (await s3.send(new ListMultipartUploadsCommand({ Bucket: B }))).Uploads?.length ?? 0);
  // other operations
  k = "get"; const g = await s3.send(new PutObjectCommand({ Bucket: B, Key: k, Body: "g" }));
  note("GetObject If-Match stale", await call(async () => (await s3.send(new GetObjectCommand({ Bucket: B, Key: k, IfMatch: '"stale"' }))).Body.transformToByteArray()));
  k = "del"; await s3.send(new PutObjectCommand({ Bucket: B, Key: k, Body: "d" }));
  await s3.send(new DeleteObjectCommand({ Bucket: B, Key: k, IfMatch: '"stale"' }));
  note("DeleteObject If-Match stale deleted the object", await s3.send(new HeadObjectCommand({ Bucket: B, Key: k })).then(() => false, () => true));
  await s3.send(new PutObjectCommand({ Bucket: B, Key: "src", Body: "s" })); await s3.send(new PutObjectCommand({ Bucket: B, Key: "dst", Body: "old" }));
  await call(() => s3.send(new CopyObjectCommand({ Bucket: B, Key: "dst", CopySource: `${B}/src`, IfNoneMatch: "*" })));
  note("CopyObject If-None-Match:* overwrote existing", (await body("dst")) === "s");
  console.log("====", name); for (const [a, b] of Object.entries(row)) console.log(a.padEnd(48), b);
}
process.exit(0);
