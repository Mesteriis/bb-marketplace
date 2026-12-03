// A bounded ZIP reader for spreadsheets: stored and deflated entries only, sizes checked before and after inflating.
import { inflateRawSync } from "node:zlib";
import { AccountError } from "../../../core/accounts/model.ts";

export type ZipLimits = { maxEntries?: number; maxEntryBytes?: number; maxTotalBytes?: number };

const tooLarge = () => new AccountError("invalid", "Файл выписки превышает допустимый размер после распаковки.");
const broken = () => new AccountError("invalid", "Файл выписки повреждён или не является XLSX.");

export function readZip(bytes: Uint8Array, limits: ZipLimits = {}) {
  const { maxEntries = 2000, maxEntryBytes = 64 * 1024 * 1024, maxTotalBytes = 128 * 1024 * 1024 } = limits;
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let at = data.length - 22; at >= Math.max(0, data.length - 22 - 0xffff); at--) {
    if (data.readUInt32LE(at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw broken();
  const count = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  if (count > maxEntries) throw tooLarge();
  const entries = new Map<string, Buffer>();
  let total = 0;
  for (let index = 0; index < count; index++) {
    if (at + 46 > data.length || data.readUInt32LE(at) !== 0x02014b50) throw broken();
    const method = data.readUInt16LE(at + 10);
    const compressed = data.readUInt32LE(at + 20);
    const size = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28);
    const extra = data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
    const local = data.readUInt32LE(at + 42);
    const name = data.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    at += 46 + nameLength + extra;
    if (size > maxEntryBytes || (total += size) > maxTotalBytes) throw tooLarge();
    if (local + 30 > data.length || data.readUInt32LE(local) !== 0x04034b50) throw broken();
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    if (start + compressed > data.length) throw broken();
    const body = data.subarray(start, start + compressed);
    let content: Buffer;
    if (method === 0) content = Buffer.from(body);
    else if (method === 8) {
      try {
        content = inflateRawSync(body, { maxOutputLength: Math.max(1, maxEntryBytes) });
      } catch (error) {
        if (error instanceof RangeError || (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw tooLarge();
        throw broken();
      }
    } else throw broken();
    if (content.length !== size) throw broken();
    entries.set(name, content);
  }
  return entries;
}
