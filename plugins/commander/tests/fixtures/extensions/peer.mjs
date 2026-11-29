import { createWriteStream } from "node:fs";

// Independent stdio peer: little-endian length, one-byte kind, then payload.
export function peer({ api = "1", onRequest, onCancel, onBytes } = {}) {
  const protocol = createWriteStream("", { fd: 3 });
  let buffered = Buffer.alloc(0);
  const send = (message) => {
    const payload = Buffer.from(JSON.stringify(message));
    const header = Buffer.alloc(5);
    header.writeUInt32LE(payload.length + 1);
    header[4] = 1;
    protocol.write(Buffer.concat([header, payload]));
  };
  const reply = (id, result = {}) => send({ type: "response", id, result });
  process.stdin.on("data", (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 4 && buffered.length >= 4 + buffered.readUInt32LE()) {
      const end = 4 + buffered.readUInt32LE();
      const kind = buffered[4];
      const body = buffered.subarray(5, end);
      buffered = buffered.subarray(end);
      if (kind === 2 || kind === 3) onBytes?.(kind, body.readUInt32LE(), body.subarray(4));
      if (kind !== 1) continue;
      const message = JSON.parse(body.toString());
      if (message.type === "hello") send({ type: "hello", api, kinds: ["viewer", "provider"] });
      if (message.type === "request") onRequest?.(message, reply, send);
      if (message.type === "response") onRequest?.(message, reply, send);
      if (message.type === "cancel") {
        process.stderr.write("cancel " + message.id + "\n");
        onCancel?.(message, reply);
      }
    }
  });
}
