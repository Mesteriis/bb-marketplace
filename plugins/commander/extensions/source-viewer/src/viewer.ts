import type { FileHandle, ViewerBlock, ViewerImpl } from "../../sdk/src/index.ts";
import { highlight } from "./highlight.ts";

const languages = new Map([
  ["rs", "rust"], ["ts", "typescript"], ["tsx", "tsx"], ["js", "javascript"], ["jsx", "jsx"],
  ["py", "python"], ["go", "go"], ["md", "markdown"], ["json", "json"], ["toml", "toml"],
  ["yaml", "yaml"], ["yml", "yaml"], ["sh", "bash"], ["bash", "bash"],
]);

const CHUNK_BYTES = 2048;
// Even one token per byte in each block keeps four blocks below the 1 MiB frame cap.
const WINDOW_BLOCKS = 4;
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

type Cursor = { offset: bigint; line: number };

function completePrefix(bytes: Buffer): number {
  const newline = bytes.lastIndexOf(10);
  if (newline >= 0) return newline + 1;
  // A line longer than a block continues at the same line number. Keep an
  // incomplete UTF-8 character or CRLF together in the next block.
  let start = bytes.length - 1;
  if (bytes[start] === 13) return start;
  while (start > bytes.length - 4 && (bytes[start] & 0xc0) === 0x80) start--;
  const lead = bytes[start];
  const width = lead >= 0xf0 && lead <= 0xf4 ? 4 : lead >= 0xe0 && lead <= 0xef ? 3
    : lead >= 0xc2 && lead <= 0xdf ? 2 : 1;
  return start + width > bytes.length ? start : bytes.length;
}

async function fill(file: FileHandle, offset: bigint, length: number, prefix: Buffer = Buffer.alloc(0)): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let used = prefix.copy(buffer);
  while (used < length) {
    file.signal.throwIfAborted();
    const bytes = await file.read(offset + BigInt(used), length - used);
    if (bytes.length === 0 || bytes.length > length - used) throw new Error("Invalid source read length");
    buffer.set(bytes, used);
    used += bytes.length;
  }
  return buffer;
}

function textFor(bytes: Buffer): string {
  return decoder.decode(bytes).replace(/\r\n/g, "\n").replace(/\n$/, "");
}

export const sourceViewer: ViewerImpl = {
  async open(file) {
    const suffix = /\.([^.]+)$/.exec(file.name.toLowerCase())?.[1];
    const lang = suffix && languages.get(suffix);
    if (!lang) return { blocks: [] };

    const size = BigInt(file.size);
    const cursors: Cursor[] = [{ offset: 0n, line: 1 }];
    // Retain only offsets and line numbers for old blocks, plus the unconsumed
    // tail of the most recent read. Forward paging does not reread that tail.
    let tail: Buffer = Buffer.alloc(0);

    async function scan(index: number, handle: FileHandle) {
      const { offset, line } = cursors[index];
      const length = Number(size - offset < BigInt(CHUNK_BYTES) ? size - offset : BigInt(CHUNK_BYTES));
      const bytes = await fill(handle, offset, length, tail);
      const consumed = offset + BigInt(length) === size ? length : completePrefix(bytes);
      const end = offset + BigInt(consumed);
      const block = bytes.subarray(0, consumed);
      if (index === cursors.length - 1) {
        let nextLine = line;
        for (const byte of block) if (byte === 10) nextLine++;
        cursors.push({ offset: end, line: nextLine });
        tail = bytes.subarray(consumed);
      }
      return block;
    }

    const first = highlight(textFor(await scan(0, file)), lang, 1);
    if (cursors[1].offset === size) return { blocks: [first], totalLines: first.lines.length };
    return {
      blocks: [first],
      async window(from, count, handle) {
        while (from >= cursors.length && cursors.at(-1)!.offset < size) {
          await scan(cursors.length - 1, handle);
        }
        const blocks: ViewerBlock[] = [];
        for (let i = from; i - from < Math.min(count, WINDOW_BLOCKS); i++) {
          const cursor = cursors[i];
          if (!cursor || cursor.offset >= size) break;
          if (i === 0) {
            blocks.push(first);
            continue;
          }
          const next = cursors[i + 1];
          const bytes = next ? await fill(handle, cursor.offset, Number(next.offset - cursor.offset)) : await scan(i, handle);
          blocks.push(highlight(textFor(bytes), lang, cursor.line));
        }
        return blocks;
      },
    };
  },
};
