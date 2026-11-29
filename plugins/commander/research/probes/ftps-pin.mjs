// FTPS: exact SHA-256 of the leaf on control AND data channels, before USER/PASS, strict PROT P.
// Env: S23_DIR (pins.json, explicit.pem), FTP_PASS. The server-side USER count is read afterwards with
//   docker exec s23-ftp-explicit sh -c 'grep -c "\"USER" /var/log/vsftpd.log'
import * as ftp from "basic-ftp"; import fs from "node:fs"; import { Readable } from "node:stream";
const dir = process.env.S23_DIR; const pins = JSON.parse(fs.readFileSync(`${dir}/pins.json`, "utf8")); const pem = fs.readFileSync(`${dir}/explicit.pem`);
const out = (k, v) => console.log(k.padEnd(52), typeof v === "string" ? v : JSON.stringify(v));
const fp = (c) => c.fingerprint256.replace(/:/g, "").toLowerCase();
function tlsOptions(pin, counter) {
  // chain check is on (ca = the pinned self-signed certificate); the callback adds the exact leaf comparison.
  return { ca: [pem], rejectUnauthorized: true, host: "127.0.0.1", checkServerIdentity: (_h, cert) => { counter.calls++; return fp(cert) === pin ? undefined : new Error("tls_rejected"); } };
}
async function session(pin, label) {
  const counter = { calls: 0 }; const c = new ftp.Client(8000); let phase = "connect";
  try {
    await c.connect("127.0.0.1", 19021); phase = "tls"; await c.useTLS(tlsOptions(pin, counter));
    phase = "pbsz/prot"; await c.send("PBSZ 0"); const r = await c.send("PROT P"); if (r.code !== 200) throw new Error("PROT P refused");
    phase = "login"; await c.login("s23", process.env.FTP_PASS); await c.send("TYPE I");
    phase = "data"; await c.uploadFrom(Readable.from([Buffer.from("pinned")]), `pin-${label}.txt`); const n = (await c.list()).length;
    out(label, { result: "ok", phase: "data transfer done", listed: n, checkServerIdentityCalls: counter.calls, controlSocketEncrypted: c.ftp.socket.encrypted });
  } catch (e) { out(label, { result: String(e.message).slice(0, 50), failedIn: phase, checkServerIdentityCalls: counter.calls }); }
  c.close();
}
await session(pins.explicit, "right leaf SHA-256");
await session("11".repeat(32), "wrong SHA-256 (same server)");
