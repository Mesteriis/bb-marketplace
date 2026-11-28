// Minimal plain FTP server: EPSV refused, PASV answers with a foreign address. Counts USER commands and data-port connections.
// The default basic-ftp client must refuse; node's sandbox/network layer would report a connect to 203.0.113.9 as EPERM.
import net from "node:net"; import * as ftp from "basic-ftp";
const stats = { users: 0, passv: 0, epsv: 0 };
const server = net.createServer((s) => { s.write("220 fake\r\n"); let buf = "";
  s.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\r\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2); const [cmd] = line.split(" ");
    if (cmd === "USER") { stats.users++; s.write("331 pw\r\n"); } else if (cmd === "PASS") s.write("230 in\r\n");
    else if (cmd === "FEAT") s.write("211-Features\r\n EPSV\r\n211 End\r\n"); else if (cmd === "EPSV") { stats.epsv++; s.write("500 no EPSV\r\n"); }
    else if (cmd === "PASV") { stats.passv++; s.write("227 Entering Passive Mode (203,0,113,9,78,32)\r\n"); }
    else if (cmd === "QUIT") s.end("221 bye\r\n"); else s.write("200 ok\r\n"); } }); s.on("error", () => {}); });
await new Promise((r) => server.listen(19700, "127.0.0.1", r));
const c = new ftp.Client(5000); await c.connect("127.0.0.1", 19700); await c.login("u", "p");
const t = Date.now(); const res = await c.list("/").then(() => "listed", (e) => String(e.message).slice(0, 170));
console.log("default client, EPSV refused, PASV foreign =>", res, `(${Date.now() - t} ms)`, JSON.stringify(stats));
c.close(); server.close(); process.exit(0);
