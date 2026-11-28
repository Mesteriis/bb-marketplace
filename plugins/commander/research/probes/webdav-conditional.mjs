// WebDAV conditional publication. BASE = http://127.0.0.1:19080 (Apache stand); Go and rclone servers were measured the same way
// in the first audit run but are not part of run-stands.sh. Env: BASE, DAV_PASS.
const base = process.env.BASE; const auth = "Basic " + Buffer.from("s23:" + process.env.DAV_PASS).toString("base64");
const rq = (m, p, { headers = {}, body } = {}) => fetch(base + p, { method: m, headers: { Authorization: auth, ...headers }, body, redirect: "manual" });
const etag = async (p) => (await rq("HEAD", p)).headers.get("etag"); const text = async (p) => (await rq("GET", p)).text(); const row = [];
const res = (k, v) => { row.push(`${k.padEnd(58)} ${v}`); };
await rq("MKCOL", "/f/");
const forms = { "If-Match": (e) => ({ "If-Match": e }), "If([e])": (e) => ({ If: `([${e}])` }) };
for (const [f, mk] of Object.entries(forms)) {
  await rq("PUT", "/f/p", { body: "1" }); const e = await etag("/f/p");
  res(`PUT ${f} fresh`, (await rq("PUT", "/f/p", { body: "2", headers: mk(e) })).status + " content=" + await text("/f/p"));
  res(`PUT ${f} stale`, (await rq("PUT", "/f/p", { body: "3", headers: mk(e) })).status + " content=" + await text("/f/p"));
  // conditional MOVE: version of the DESTINATION, tagged list
  await rq("PUT", "/f/d", { body: "DDDD" }); const de = await etag("/f/d"); await rq("PUT", "/f/s", { body: "S" });
  const hd = (v) => f === "If-Match" ? { "If-Match": v } : { If: `<${base}/f/d> ${mk(v).If}` };
  let r = await rq("MOVE", "/f/s", { headers: { Destination: base + "/f/d", Overwrite: "T", ...hd('"stale"') } }); res(`MOVE Overwrite:T ${f} dest stale`, r.status + " dest=" + await text("/f/d"));
  r = await rq("MOVE", "/f/s", { headers: { Destination: base + "/f/d", Overwrite: "T", ...hd(de) } }); res(`MOVE Overwrite:T ${f} dest fresh`, r.status + " dest=" + await text("/f/d"));
}
await rq("PUT", "/f/c", { body: "1" }); res("PUT If-None-Match:* existing", (await rq("PUT", "/f/c", { body: "2", headers: { "If-None-Match": "*" } })).status + " content=" + await text("/f/c"));
await rq("PUT", "/f/m1", { body: "a" }); await rq("PUT", "/f/m2", { body: "b" }); res("MOVE Overwrite:F existing", (await rq("MOVE", "/f/m1", { headers: { Destination: base + "/f/m2", Overwrite: "F" } })).status + " dest=" + await text("/f/m2"));
await rq("MKCOL", "/f/tree/"); await rq("PUT", "/f/tree/child", { body: "x" }); res("DELETE non-empty collection", (await rq("DELETE", "/f/tree/")).status + " child_status=" + (await rq("HEAD", "/f/tree/child")).status);
console.log(row.join("\n")); process.exit(0);
