import { peer } from "./peer.mjs";

const callbacks = new Map();
peer({
  onBytes(kind, id, bytes) {
    const item = callbacks.get(id);
    if (item) item.value = kind === 3 ? bytes[0] : bytes.toString();
  },
  onRequest(message, reply, send) {
    if (message.type === "response") {
      const item = callbacks.get(message.id);
      if (!item) return;
      callbacks.delete(message.id);
      if (item.method === "viewer.window") {
        reply(item.id, { docId: "doc", total: 0, blocks: [] });
        process.stderr.write(item.value + "\n");
      } else {
        if (item.value === 120) process.stderr.write("received fixture value\n");
        if (item.method === "provider.probe") {
          reply(item.id, { capabilities: { read: item.value === 120 ? "yes" : "no" } });
        } else {
          reply(item.id, { byteLength: 0 });
        }
      }
      return;
    }
    if (message.method === "viewer.close") {
      if (message.params.docId === "stderr") process.stderr.write("123456789abcdef\n");
      if (message.params.docId === "env") {
        process.stderr.write(JSON.stringify({
          keys: Object.keys(process.env).sort(),
          markerAbsent: !Object.hasOwn(process.env, "S35_TEST_PARENT_MARKER"),
          path: process.env.PATH,
        }) + "\n");
      }
      reply(message.id);
    }
    const reverseId = message.id + 100;
    if (message.method === "viewer.window") {
      callbacks.set(reverseId, { id: message.id, method: message.method, value: "refused" });
      send({ type: "request", id: reverseId, method: "host.read", params: { fileHandle: "file", offset: "3", length: 2 } });
    }
    if (message.method === "provider.read" || message.method === "provider.probe") {
      callbacks.set(reverseId, { id: message.id, method: message.method });
      send({ type: "request", id: reverseId, method: "host.secret", params: {
        profileHandle: message.params.provider.config.askHandle ?? message.params.provider.profileHandle,
      } });
    }
  },
});
