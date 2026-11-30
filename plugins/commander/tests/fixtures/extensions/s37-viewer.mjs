import { peer } from "./peer.mjs";

const requests = new Map();
peer({
  onBytes(kind, id, bytes) {
    if (kind === 2) requests.get(id)?.chunks.push(bytes);
  },
  onRequest(message, reply, send) {
    if (message.type === "response") {
      const request = requests.get(message.id);
      if (!request) return;
      requests.delete(message.id);
      if (message.error) return send({ type: "response", id: request.id, error: message.error });
      request.parts.push(Buffer.concat(request.chunks).toString("utf8"));
      if (request.parts.length === 1) {
        request.chunks = [];
        requests.set(message.id + 1, request);
        return send({ type: "request", id: message.id + 1, method: "host.read", params: {
          fileHandle: request.fileHandle, offset: "4", length: 2,
        } });
      }
      return reply(request.id, { docId: request.fileHandle, total: 2, blocks: [
        { kind: "fields", pairs: [
          { name: "Name", value: request.name },
          { name: "Part", value: request.parts.join("/") },
        ] },
        { kind: "table", columns: ["Format", "Size"], rows: [["FX", "6"]] },
      ] });
    }
    if (message.method === "viewer.close") return reply(message.id);
    if (message.method === "viewer.window") {
      return reply(message.id, { docId: message.params.docId, total: 2, blocks: [] });
    }
    if (message.method === "viewer.open") {
      const { fileHandle, name } = message.params.file;
      const id = message.id + 100;
      requests.set(id, { id: message.id, fileHandle, name, chunks: [], parts: [] });
      send({ type: "request", id, method: "host.read", params: { fileHandle, offset: "0", length: 2 } });
    }
  },
});
