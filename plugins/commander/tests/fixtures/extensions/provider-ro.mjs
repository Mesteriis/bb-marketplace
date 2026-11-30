import { createWriteStream } from "node:fs";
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
      try { received.set(id, JSON.parse(bytes.toString("utf8")).token === "fixture-vault-token"); }
      finally { bytes.fill(0); }
    }
  },
  onRequest(message, reply, send) {
    if (message.type === "response") {
      const done = callbacks.get(message.id);
      callbacks.delete(message.id);
      const got = received.get(message.id) === true;
      received.delete(message.id);
      done?.(got && !message.error);
      return;
    }
    const { id, method, params } = message;
    process.stderr.write(method + "\n");
    const { provider } = params;
    if (method === "provider.probe") {
      const result = { capabilities: { list: "yes", stat: "yes", read: "yes", seek: "yes", probe: "yes" } };
      if (provider.config.testSecret !== true) return reply(id, result);
      const callback = next++;
      callbacks.set(callback, (got) => {
        if (provider.config.foreignHandle ? !got : got) reply(id, result);
        else send({ type: "response", id, error: { code: "auth_failed", message: "fixture credential check failed" } });
      });
      send({ type: "request", id: callback, method: "host.secret", params: {
        profileHandle: provider.config.foreignHandle ?? provider.profileHandle,
        tlsLeafSha256: "a".repeat(64), tlsAuthorized: provider.config.authorized ?? true,
      } });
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
  },
});
