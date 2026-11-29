// Does Authorization follow a 307 to another port of the same host?
import http from "node:http"; import { createClient } from "webdav"; import { S3Client, HeadObjectCommand } from "@aws-sdk/client-s3";
let seen = []; const trap = http.createServer((q, r) => { seen.push(q.headers.authorization ?? null); r.writeHead(207, { "Content-Type": "application/xml" }); r.end('<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"></D:multistatus>'); });
const redir = http.createServer((q, r) => { r.writeHead(307, { Location: "http://127.0.0.1:19602" + q.url }); r.end(); });
await new Promise((r) => trap.listen(19602, "127.0.0.1", r)); await new Promise((r) => redir.listen(19601, "127.0.0.1", r));
const t = async (n, f) => { seen = []; let res = "ok"; try { await f(); } catch (e) { res = "ERR " + String(e.message).slice(0, 40); } console.log(n.padEnd(46), JSON.stringify({ res, authorizationReachedOtherPort: seen.some(Boolean), requestsOnOtherPort: seen.length })); };
await t("webdav 5.11.0 (node-fetch 3.3.2) PROPFIND", () => createClient("http://127.0.0.1:19601", { username: "u", password: "p" }).getDirectoryContents("/"));
await t("fetch redirect: follow", () => fetch("http://127.0.0.1:19601/x", { headers: { Authorization: "Basic cDpw" } }));
await t("fetch redirect: manual", () => fetch("http://127.0.0.1:19601/x", { headers: { Authorization: "Basic cDpw" }, redirect: "manual" }));
await t("AWS SDK v3 HeadObject", () => new S3Client({ endpoint: "http://127.0.0.1:19601", region: "us-east-1", forcePathStyle: true, credentials: { accessKeyId: "a", secretAccessKey: "b" }, maxAttempts: 1 }).send(new HeadObjectCommand({ Bucket: "b", Key: "k" })));
process.exit(0);
