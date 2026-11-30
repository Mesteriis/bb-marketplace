import { peer } from "./peer.mjs";

const requests = new Map();
const paged = new Set();
const budgetWindows = new Set();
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
      if (request.budget !== undefined) {
        if (request.budget === 1) {
          if (request.name === "budget-window.fx") budgetWindows.add(request.fileHandle);
          return reply(request.id, {
            docId: request.fileHandle, total: request.name === "budget-window.fx" || request.window ? 2 : 1,
            blocks: [{ kind: "message", tone: "info", text: request.window ? "window complete" : "budget complete" }],
          });
        }
        request.budget--;
        requests.set(message.id + 1, request);
        return send({ type: "request", id: message.id + 1, method: "host.read", params: {
          fileHandle: request.fileHandle, offset: "0", length: 524288,
        } });
      }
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
    if (message.method === "viewer.close") {
      paged.delete(message.params.docId);
      budgetWindows.delete(message.params.docId);
      return reply(message.id);
    }
    if (message.method === "viewer.window") {
      const { docId, from } = message.params;
      if (budgetWindows.has(docId)) {
        const id = message.id + 100;
        requests.set(id, { id: message.id, fileHandle: docId, chunks: [], budget: 1, window: true });
        return send({ type: "request", id, method: "host.read", params: { fileHandle: docId, offset: "0", length: 524288 } });
      }
      if (paged.has(docId)) return reply(message.id, {
        docId, total: 1000000, blocks: [{ kind: "message", tone: "info", text: "Block " + (from + 1) }],
      });
      return reply(message.id, { docId, total: 2, blocks: [] });
    }
    if (message.method === "viewer.open") {
      const { fileHandle, name } = message.params.file;
      if (name === "paged.fx") {
        paged.add(fileHandle);
        return reply(message.id, { docId: fileHandle, total: 1000000, blocks: [] });
      }
      const id = message.id + 100;
      if (name === "budget.fx" || name === "budget-window.fx") {
        requests.set(id, { id: message.id, fileHandle, name, chunks: [], budget: name === "budget-window.fx" ? 2 : 3 });
        return send({ type: "request", id, method: "host.read", params: { fileHandle, offset: "0", length: 524288 } });
      }
      requests.set(id, { id: message.id, fileHandle, name, chunks: [], parts: [] });
      send({ type: "request", id, method: "host.read", params: { fileHandle, offset: "0", length: 2 } });
    }
  },
});
