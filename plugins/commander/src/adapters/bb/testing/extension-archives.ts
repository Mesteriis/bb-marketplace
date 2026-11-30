import { once } from "node:events";
import { deflateRawSync, gzipSync } from "node:zlib";
import { pack } from "tar-stream";

type Item = { name: string; body?: Buffer; type?: "character-device" | "fifo"; declaredSize?: number };

export async function fixtureTar(items: Item[]): Promise<Buffer> {
  const archive = pack();
  const chunks: Buffer[] = [];
  archive.on("data", (chunk) => { if (Buffer.isBuffer(chunk)) chunks.push(chunk); });
  const done = once(archive, "end");
  for (const { name, type, body = Buffer.alloc(0) } of items) archive.entry({ name, type }, body);
  archive.finalize();
  await done;
  const bytes = Buffer.concat(chunks);
  const last = items.at(-1);
  if (last?.declaredSize !== undefined) {
    // Increase the final header's declaration and omit padding/end blocks to simulate truncation.
    let offset = 0;
    for (const item of items.slice(0, -1)) offset += 512 + Math.ceil((item.body?.length ?? 0) / 512) * 512;
    const header = bytes.subarray(offset, offset + 512);
    header.write(last.declaredSize.toString(8).padStart(11, "0") + "\0", 124);
    header.fill(32, 148, 156);
    header.write(header.reduce((sum, value) => sum + value, 0).toString(8).padStart(6, "0") + "\0 ", 148);
    return gzipSync(bytes.subarray(0, offset + 512 + (last.body?.length ?? 0)));
  }
  return gzipSync(bytes);
}

export function fixtureZip(items: Item[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const item of items) {
    const name = Buffer.from(item.name);
    const body = item.body ?? Buffer.alloc(0);
    const packed = deflateRawSync(body);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(packed.length, 18);
    header.writeUInt32LE(item.declaredSize ?? body.length, 22);
    header.writeUInt16LE(name.length, 26);
    const row = Buffer.alloc(46);
    row.writeUInt32LE(0x02014b50);
    row.writeUInt16LE(0x314, 4);
    header.copy(row, 6, 4, 28);
    const mode = item.type === "character-device" ? 0o020644 : item.type === "fifo" ? 0o010644 : 0o100644;
    row.writeUInt32LE(mode * 65536, 38);
    row.writeUInt32LE(offset, 42);
    local.push(header, name, packed);
    central.push(row, name);
    offset += header.length + name.length + packed.length;
  }
  const entries = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(entries.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, entries, end]);
}
