// A host stand-in for the orphan test: starts reading a decompression bomb with the checks off, prints the reader
// child's pid and waits to be killed.
import { createDeflate } from "node:zlib";
import { pdfLines } from "../../src/adapters/bb/payroll/pdf-text.ts";
import { pdfWithStream } from "./pdf-fixture.ts";

const deflate = createDeflate({ level: 9 });
const parts: Buffer[] = [];
deflate.on("data", (part: Buffer) => parts.push(part));
const done = new Promise(resolve => deflate.on("end", resolve));
const chunk = Buffer.alloc(1024 * 1024);
for (let index = 0; index < 3000; index++) if (!deflate.write(chunk)) await new Promise(resolve => deflate.once("drain", resolve));
deflate.end();
await done;
void pdfLines(pdfWithStream(new Uint8Array(Buffer.concat(parts))), {
  inflateBudgetMb: Infinity, rssLimitMb: 100_000, timeoutMs: 600_000, onChild: pid => console.log(pid),
}).catch(() => undefined);
setInterval(() => undefined, 1000);
