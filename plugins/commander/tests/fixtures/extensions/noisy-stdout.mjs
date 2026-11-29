import { peer } from "./peer.mjs";

peer({ onRequest({ params }) {
  if (params.docId === "oversized") {
    const header = Buffer.alloc(5);
    header.writeUInt32LE(1_048_577);
    header[4] = 1;
    process.stdout.write(header);
  } else {
    console.log("unexpected debug output");
  }
} });
