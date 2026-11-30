import { writeSync } from "node:fs";
import { peer } from "./peer.mjs";

peer({ onRequest({ id, params }, reply) {
  if (params.docId === "oversized") {
    const header = Buffer.alloc(5);
    header.writeUInt32LE(1_048_577);
    header[4] = 1;
    writeSync(3, header);
  } else if (params.docId === "garbage") {
    writeSync(3, "unexpected protocol output");
  } else {
    console.log("123456789abcdef");
    reply(id);
  }
} });
