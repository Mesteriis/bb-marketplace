// Which way of pinning a TLS fingerprint keeps credentials off the wire? A trap TLS server counts received application bytes.
import tls from "node:tls"; import https from "node:https"; import { X509Certificate } from "node:crypto"; import { execSync } from "node:child_process"; import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const d = fs.mkdtempSync(path.join(os.tmpdir(), "pin-")); const sh = (c) => execSync(c, { cwd: d, stdio: "ignore" });
for (const n of ["a", "b"]) sh(`openssl req -x509 -newkey rsa:2048 -nodes -keyout ${n}.key -out ${n}.pem -days 2 -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"`);
const key = fs.readFileSync(path.join(d, "a.key")), cert = fs.readFileSync(path.join(d, "a.pem"));
const fp = (c) => c.fingerprint256.replace(/:/g, "").toLowerCase(); const realFp = new X509Certificate(cert).fingerprint256.replace(/:/g, "").toLowerCase(); const wrongFp = "00".repeat(32);
let received = 0;
const server = tls.createServer({ key, cert }, (s) => { s.on("data", () => received++); s.on("error", () => {}); s.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"); });
await new Promise((r) => server.listen(19555, "127.0.0.1", r));
const req = (agent) => new Promise((res) => { received = 0;
  const r = https.request({ host: "127.0.0.1", port: 19555, path: "/", headers: { Authorization: "Basic c2VjcmV0" }, agent }, (resp) => { resp.resume(); resp.on("end", () => res({ http: resp.statusCode, bytesAtServer: received })); });
  r.on("error", (e) => setTimeout(() => res({ error: String(e.message).slice(0, 36), bytesAtServer: received }), 200)); r.end(); });
let cbCalls = 0;
const A = (pin) => new https.Agent({ keepAlive: false, rejectUnauthorized: false, checkServerIdentity: (_h, c) => { cbCalls++; return fp(c) === pin ? undefined : new Error("pin"); } });
const B = (pin) => new https.Agent({ keepAlive: false, rejectUnauthorized: false, createConnection: (o) => { const s = tls.connect({ ...o, rejectUnauthorized: false }); s.once("secureConnect", () => { if (fp(s.getPeerCertificate()) !== pin) s.destroy(new Error("pin")); }); return s; } });
class E extends https.Agent { constructor(pin) { super({ keepAlive: false }); this.pin = pin; }
  createConnection(o, cb) { const s = tls.connect({ ...o, rejectUnauthorized: false }); s.once("secureConnect", () => { if (fp(s.getPeerCertificate()) === this.pin) cb(null, s); else { s.destroy(); cb(new Error("tls_rejected")); } }); s.once("error", (e) => cb(e)); } }
const rows = [["A rejectUnauthorized:false + checkServerIdentity, wrong pin", () => A(wrongFp)], ["B check in secureConnect, wrong pin", () => B(wrongFp)],
  ["E socket handed over after check, wrong pin", () => new E(wrongFp)], ["E socket handed over after check, right pin", () => new E(realFp)], ["C ca = pinned PEM, right cert", () => new https.Agent({ ca: cert, keepAlive: false })]];
for (const [label, mk] of rows) console.log(label.padEnd(64), JSON.stringify(await req(mk())), label.startsWith("A") ? `callbackCalls=${cbCalls}` : "");
server.close();
// C with a different certificate at the server
const s2 = tls.createServer({ key: fs.readFileSync(path.join(d, "b.key")), cert: fs.readFileSync(path.join(d, "b.pem")) }, (s) => { s.on("data", () => received++); s.on("error", () => {}); s.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"); });
await new Promise((r) => s2.listen(19555, "127.0.0.1", r)); console.log("C ca = pinned PEM, other cert at the server".padEnd(64), JSON.stringify(await req(new https.Agent({ ca: cert, keepAlive: false })))); s2.close();
fs.rmSync(d, { recursive: true }); process.exit(0);
