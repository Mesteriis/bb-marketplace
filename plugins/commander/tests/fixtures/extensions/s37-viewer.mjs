import { peer } from "./peer.mjs";

const requests = new Map();
const paged = new Set();
const budgetWindows = new Set();
const handledBudgetDenials = new Set();
const sdkDocuments = new Set();
let evictedSdkDocument = false;
const budgetOpens = new Map();
const carryDocuments = new Map();
let approvedOpens = 0;
let baseOpens = 0;

function block(docId, total, reply, id, text) {
  return reply(id, { docId, total, blocks: [{ kind: "message", tone: "info", text }] });
}
peer({
  onBytes(kind, id, bytes) {
    if (kind === 2) requests.get(id)?.chunks.push(bytes);
  },
  onRequest(message, reply, send) {
    if (message.type === "response") {
      const request = requests.get(message.id);
      if (!request) return;
      requests.delete(message.id);
      if (message.error) {
        if (request.name === "handled-budget.fx") {
          handledBudgetDenials.add(request.fileHandle);
          return reply(request.id, { docId: request.fileHandle, total: 0, blocks: [] });
        }
        return send({ type: "response", id: request.id, error: message.error });
      }
      if (request.carry) return block(request.fileHandle, 3, reply, request.id, request.text);
      if (request.budget !== undefined) {
        if (request.budget === 1) {
          if (request.name === "budget-window.fx") budgetWindows.add(request.fileHandle);
          if (request.name === "evicted-budget.fx") sdkDocuments.add(request.fileHandle);
          return reply(request.id, {
            docId: request.fileHandle, total: request.name === "budget-window.fx" || request.name === "evicted-budget.fx" || request.window ? 2 : 1,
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
      sdkDocuments.delete(message.params.docId);
      carryDocuments.delete(message.params.docId);
      if (handledBudgetDenials.delete(message.params.docId)) process.stderr.write("closed after denied read\n");
      return reply(message.id);
    }
    if (message.method === "viewer.window") {
      const { docId, from } = message.params;
      const carry = carryDocuments.get(docId);
      if (carry) {
        const id = message.id + 100;
        requests.set(id, { id: message.id, fileHandle: docId, chunks: [], carry: true, text: "continued" });
        return send({ type: "request", id, method: "host.read", params: {
          fileHandle: docId, offset: "0", length: from === 1 ? carry : 1,
        } });
      }
      if (sdkDocuments.has(docId)) {
        if (!evictedSdkDocument) {
          evictedSdkDocument = true;
          sdkDocuments.delete(docId);
          return send({ type: "response", id: message.id, error: { code: "not_found", message: "Document is closed" } });
        }
        return reply(message.id, { docId, total: 2, blocks: [{ kind: "message", tone: "info", text: "resumed window" }] });
      }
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
      if (name === "carry-approved.fx" || name === "carry-base.fx") {
        const approved = name === "carry-approved.fx";
        const prefixLength = approved ? 1048576 : 524288;
        const attempt = approved ? ++approvedOpens : ++baseOpens;
        // The first approved open requests an estimate. The recreated instance
        // defers further reads until the requested document window.
        if (approved && attempt >= 3 || !approved && attempt > 1) {
          carryDocuments.set(fileHandle, prefixLength);
          return block(fileHandle, 3, reply, message.id, "reopened");
        }
        carryDocuments.set(fileHandle, prefixLength);
        requests.set(id, { id: message.id, fileHandle, chunks: [], carry: true, text: "initial" });
        return send({ type: "request", id, method: "host.read", params: {
          fileHandle, offset: "0", length: approved && attempt === 1 ? 1048577 : prefixLength,
        } });
      }
      if (name === "budget.fx" || name === "budget-window.fx" || name === "handled-budget.fx" || name === "small-budget.fx" || name === "evicted-budget.fx") {
        const count = (budgetOpens.get(name) ?? 0) + 1;
        budgetOpens.set(name, count);
        if (count > 2 && name === "budget.fx") return block(fileHandle, 1, reply, message.id, "budget complete");
        if (count > 2 && name === "evicted-budget.fx") {
          sdkDocuments.add(fileHandle);
          return block(fileHandle, 2, reply, message.id, "budget complete");
        }
        requests.set(id, { id: message.id, fileHandle, name, chunks: [], budget: name === "budget-window.fx" ? 2 : 3 });
        return send({ type: "request", id, method: "host.read", params: { fileHandle, offset: "0", length: 524288 } });
      }
      requests.set(id, { id: message.id, fileHandle, name, chunks: [], parts: [] });
      send({ type: "request", id, method: "host.read", params: { fileHandle, offset: "0", length: 2 } });
    }
  },
});
