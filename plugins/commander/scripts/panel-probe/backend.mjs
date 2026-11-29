// S31 panel probe, server side: the real Commander server (server.ts) over an in-memory SQLite and the host filesystem
// worker, behind a plain HTTP /rpc, plus the built panel as static files. Prints the port, then waits for SIGTERM.
//   node --experimental-transform-types scripts/panel-probe/backend.mjs <dist dir> <directory with the entries> <an empty directory: the home of the other pane>
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const plugin = fileURLToPath(new URL("../..", import.meta.url));
const [dist, root, empty] = process.argv.slice(2);
const { default: activate } = await import(plugin + "server.ts");
const { createHostFs } = await import(plugin + "src/adapters/bb/host-fs/index.ts");
const { rpcSchemas } = await import(plugin + "src/core/wire/rpc.ts");
const { default: Database } = await import(plugin + "node_modules/better-sqlite3/lib/index.js");
const fs = createHostFs();
const db = new Database(":memory:");
const shutdown = new AbortController();
const hooks = [], kv = new Map();
let handlers, service;
activate({
  pluginId: "makosh-commander",
  sdk: { hosts: { list: async () => [{ id: "fixture", name: "Fixture" }] }, plugins: { list: async () => ({ plugins: [] }), callRpc: async () => { throw new Error("no plugin RPC in the probe"); } } },
  // The edit policy of S16 is on (experimental_paths.dataDir): the listing pays for it, as in the real host.
  hosts: { experimental_client: () => ({ call: (method, data, { signal }) => method === "home"
    ? Promise.resolve({ path: { segments: empty.split("/").filter(Boolean).map((t) => ({ t })) }, caseSensitive: false })
    : fs.rpcHandlers[method](data, { signal: signal ?? shutdown.signal, experimental_paths: { dataDir: join(root, "..", "datadir") } }) }) },
  storage: { database: () => db, migrate: (_, sql) => sql.forEach((s) => db.exec(s)), kv: { get: async (k) => kv.get(k), set: async (k, v) => kv.set(k, v) } },
  rpc: { register: (_, value) => { handlers = value; } },
  realtime: { publish() {} }, log: { warn: console.warn, error: console.error },
  background: { service: (_, task) => { service = task.start(shutdown.signal); } },
  onDispose: (hook) => hooks.push(hook), agents: { registerTool() {} }, cli: { register() {} },
});
const status = { dirListStarted: 0, dirListFinished: 0, rows: 0 };
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
const server = createServer(async (req, res) => {
  try {
    if (req.url === "/harness-status") { res.end(JSON.stringify(status)); return; }
    if (req.method === "GET") {
      const file = join(dist, normalize(req.url === "/" ? "/index.html" : req.url.split("?")[0]).replace(/^(\.\.[/\\])+/, ""));
      res.setHeader("content-type", types[extname(file)] ?? "application/octet-stream");
      res.end(await readFile(file));
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { method, input } = JSON.parse(Buffer.concat(chunks).toString());
    const tracked = method === "dir_list";
    if (tracked) status.dirListStarted++;
    const contract = rpcSchemas[method];
    let out;
    try { out = contract.output.parse(await handlers[method](contract.input.parse(input), { experimental_caller: { kind: "client" }, experimental_signal: shutdown.signal })); }
    finally { if (tracked) status.dirListFinished++; }
    if (tracked) status.rows += out.entries.length;
    res.end(JSON.stringify(out));
  } catch (error) { res.statusCode = 500; res.end(JSON.stringify({ message: error.message })); }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
console.log(server.address().port);
await new Promise((resolve) => process.on("SIGTERM", resolve));
server.close();
shutdown.abort();
for (const hook of hooks) await hook();
await service;
await fs.dispose();
db.close();
