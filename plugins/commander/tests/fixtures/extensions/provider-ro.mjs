import { createWriteStream, writeSync } from "node:fs";
import { peer } from "./peer.mjs";

const files = new Map([["alpha.txt", "abcdef"], ["beta.txt", "second"]]);
const entry = (name) => ({
  name: { t: name }, kind: "file", size: String(files.get(name).length), mtimeNs: "1000000000",
  mtimePrecision: "ns", mode: null, linkTarget: null, hidden: false, version: "v1",
});
const protocol = createWriteStream("", { fd: 3 });
const callbacks = new Map();
const received = new Map();
let next = 1000;
peer({
  onBytes(kind, id, bytes) {
    if (kind === 3) {
      try { received.set(id, JSON.parse(bytes.toString("utf8"))); }
      finally { bytes.fill(0); }
    }
  },
  onRequest(message, reply, send) {
    if (message.type === "response") {
      const done = callbacks.get(message.id);
      callbacks.delete(message.id);
      const got = received.get(message.id);
      received.delete(message.id);
      void done?.(message.error ? undefined : got, !message.error);
      return;
    }
    const { id, method, params } = message;
    process.stderr.write(method + "\n");
    const { provider } = params;
    const transport = {
      profileHandle: provider.config.foreignHandle ?? provider.profileHandle,
      tlsLeafSha256: String(provider.config.leaf ?? "a").repeat(64), tlsAuthorized: provider.config.authorized ?? true,
    };
    if (method === "provider.list" && provider.config.listSecret === true) {
      const callback = next++;
      callbacks.set(callback, (got) => {
        if (got?.token === "fixture-vault-token") serveFile();
        else send({ type: "response", id, error: { code: "auth_failed", message: "fixture credential check failed" } });
      });
      send({ type: "request", id: callback, method: "host.secret", params: transport });
      return;
    }
    if (provider.config.forceTls === true || (provider.config.tls === "required" && provider.config.attest !== false && !(method === "provider.probe" && provider.config.testSecret === true))) {
      const callback = next++;
      callbacks.set(callback, (_got, ok) => {
        if (ok) serveFile();
        else send({ type: "response", id, error: { code: "connection_failed", message: "fixture transport refused" } });
      });
      send({ type: "request", id: callback, method: "host.tls", params: transport });
      return;
    }
    serveFile();
    function serveFile() {
    if (method === "provider.probe") {
      if (provider.config.journalMode === "split") {
        const emoji = Buffer.from("😀");
        writeSync(1, emoji.subarray(0, 2));
        setTimeout(() => {
          writeSync(2, "между\n");
          setTimeout(() => {
            writeSync(1, emoji.subarray(2));
            reply(id, { capabilities: { probe: "yes" } });
          }, 30);
        }, 30);
        return;
      }
      const result = { capabilities: { list: "yes", stat: "yes", read: "yes", seek: "yes", probe: "yes" } };
      if (provider.config.testSecret !== true) return reply(id, result);
      const callback = next++;
      callbacks.set(callback, async (got) => {
        if (provider.config.journalMode === "filtered" && got) {
          const length = Buffer.byteLength(JSON.stringify(got));
          writeSync(1, "😀" + ".".repeat(length - 2));
          await new Promise((resolve) => setTimeout(resolve, 30));
          writeSync(2, "между" + ".".repeat(length));
          await new Promise((resolve) => setTimeout(resolve, 30));
          writeSync(1, "Ж" + got.token.slice(0, 8));
          await new Promise((resolve) => setTimeout(resolve, 30));
          writeSync(1, got.token.slice(8) + "я");
        }
        if (provider.config.echoSecret && got) {
          process.stdout.write("out=" + got.token.slice(0, 8));
          await new Promise((resolve) => setTimeout(resolve, 30));
          process.stdout.write(got.token.slice(8) + "\n");
          process.stderr.write("err=" + got.extra + "\n");
        }
        if (provider.config.foreignHandle ? !got : got?.token === "fixture-vault-token") reply(id, result);
        else send({ type: "response", id, error: { code: "auth_failed", message: "fixture credential check failed" } });
      });
      send({ type: "request", id: callback, method: "host.secret", params: transport });
      return;
    }
    if (method === "provider.list") {
      const at = Number(params.cursor ?? 0);
      const names = [...files.keys()].slice(at, at + params.limit);
      return reply(id, { entries: names.map(entry), cursor: at + names.length < files.size ? String(at + names.length) : null });
    }
    const name = params.path.segments.at(-1)?.t;
    if (method === "provider.stat") return reply(id, { entry: files.has(name) ? entry(name) : null });
    if (method === "provider.read") {
      const offset = Number(params.offset);
      const bytes = Buffer.from(files.get(name)).subarray(offset, offset + params.length);
      const header = Buffer.alloc(9);
      header.writeUInt32LE(5 + bytes.length);
      header[4] = 2;
      header.writeUInt32LE(id, 5);
      protocol.write(Buffer.concat([header, bytes]));
      return reply(id, { byteLength: bytes.length });
    }
    }
  },
});
