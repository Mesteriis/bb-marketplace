// @awo00/smb2 1.1.1 against Samba: ports 19445 (signing mandatory), 19446 (encrypt required), 19447 (signing disabled), 19448 (SMB1 only).
// Restored from the audit run; not re-run during the repair. Env: SMB_PASS.
import smb2 from "@awo00/smb2";
const out = (k, v) => console.log(k.padEnd(28), typeof v === "string" ? v : JSON.stringify(v));
for (const [name, port] of [["signing=mandatory", 19445], ["smb encrypt=required", 19446], ["signing=disabled", 19447], ["SMB1-only", 19448]]) {
  try { const client = new smb2.Client("127.0.0.1", { port });
    const session = await Promise.race([client.authenticate({ domain: "", username: "s23", password: process.env.SMB_PASS }), new Promise((_, r) => setTimeout(() => r(new Error("timeout 8s")), 8000))]);
    const tree = await session.connectTree("data"); await tree.createFile("hello.txt", Buffer.from("hello smb"));
    out(name, { ok: true, names: (await tree.readDirectory("/")).map((e) => e.filename) }); await tree.removeFile("hello.txt").catch(() => {}); await client.close();
  } catch (e) { out(name, "ERR " + (typeof e === "object" ? JSON.stringify(e, (k, v) => typeof v === "bigint" ? String(v) : v).slice(0, 120) : String(e))); }
}
process.exit(0);
