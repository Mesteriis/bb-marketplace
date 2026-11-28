// Against the vsftpd stand with pasv_address=203.0.113.9 (s23-ftp-foreign, port 19023).
import * as ftp from "basic-ftp";
const pass = process.env.FTP_PASS;
const run = async (label, prep) => { const c = new ftp.Client(5000); await c.connect("127.0.0.1", 19023); await c.login("s23", pass); if (prep) c.prepareTransfer = prep;
  const r = await c.list("/").then((l) => `listed ${l.length} entries`, (e) => "ERR " + String(e.message).slice(0, 120)); console.log(label.padEnd(44), r); c.close(); };
await run("default client (EPSV first)");
await run("forced enterPassiveModeIPv4 (allowSeparateTransferHost)", ftp.enterPassiveModeIPv4);
process.exit(0);
