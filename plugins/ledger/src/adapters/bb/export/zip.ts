import { crc32, deflateRawSync } from "node:zlib";

export type ZipEntry = { path: string; bytes: Uint8Array };

export const maxPackageBytes = 128 * 1024 * 1024;

export function writeZip(entries: readonly ZipEntry[]): Buffer {
  if (entries.length >= 0xffff || entries.reduce((sum, entry) => sum + entry.bytes.length, 0) > maxPackageBytes) {
    throw new Error("Пакет превышает допустимый размер архива.");
  }
  const names = new Set<string>();
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  let directorySize = 0;
  for (const { path, bytes } of entries) {
    if (path.length > 255 || (path !== "[Content_Types].xml" && path.split("/").some(part => part !== ".rels" && !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part))) || names.has(path)) {
      throw new Error("Недопустимый или повторяющийся путь в архиве.");
    }
    names.add(path);
    const name = Buffer.from(path);
    const compressed = deflateRawSync(bytes);
    const deflated = compressed.length < bytes.length;
    const body = deflated ? compressed : Buffer.from(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(deflated ? 8 : 0, 8);
    local.writeUInt16LE(33, 12); // 1980-01-01, stable across exports.
    local.writeUInt32LE(crc32(bytes), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    files.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    directory.push(central, name);
    directorySize += central.length + name.length;
    offset += local.length + name.length + body.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...directory, end]);
}
