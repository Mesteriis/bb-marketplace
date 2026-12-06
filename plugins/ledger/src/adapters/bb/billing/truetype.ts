// A TrueType font for embedding in a PDF: the glyph of a character (cmap format 4), its advance width, the metrics of
// the font descriptor, and a subset that keeps the glyph ids as they are and the outlines of the glyphs used only
// (composite glyphs bring their parts). The subset is a function of the font and the set of glyphs: the same
// document gives the same bytes.

type Table = { offset: number; length: number };

export type TrueTypeFont = {
  unitsPerEm: number;
  ascent: number;
  descent: number;
  capHeight: number;
  bbox: [number, number, number, number];
  glyphOf(code: number): number;
  advance(glyph: number): number;
  subset(glyphs: Iterable<number>): Buffer;
};

const kept = ["OS/2", "cvt ", "fpgm", "head", "hhea", "hmtx", "maxp", "prep"];

export function parseTrueType(font: Buffer): TrueTypeFont {
  const tables = new Map<string, Table>();
  for (let index = 0, count = font.readUInt16BE(4); index < count; index++) {
    const at = 12 + index * 16;
    tables.set(font.toString("latin1", at, at + 4), { offset: font.readUInt32BE(at + 8), length: font.readUInt32BE(at + 12) });
  }
  const table = (tag: string) => {
    const found = tables.get(tag);
    if (!found) throw new Error(`В шрифте нет таблицы ${tag}.`);
    return found;
  };
  const head = table("head").offset;
  const unitsPerEm = font.readUInt16BE(head + 18);
  const longLoca = font.readInt16BE(head + 50) === 1;
  const hhea = table("hhea").offset;
  const metrics = font.readUInt16BE(hhea + 34);
  const glyphCount = font.readUInt16BE(table("maxp").offset + 4);
  const hmtx = table("hmtx").offset;
  const loca = table("loca").offset;
  const glyf = table("glyf").offset;
  const os2 = tables.get("OS/2");
  const capHeight = os2 && font.readUInt16BE(os2.offset) >= 2 ? font.readInt16BE(os2.offset + 88) : font.readInt16BE(hhea + 4);

  // cmap: the Windows Unicode BMP subtable, format 4.
  const cmap = table("cmap").offset;
  let segments: { end: number; start: number; delta: number; rangeAt: number; range: number }[] = [];
  for (let index = 0, count = font.readUInt16BE(cmap + 2); index < count; index++) {
    const at = cmap + 4 + index * 8;
    const sub = cmap + font.readUInt32BE(at + 4);
    if (font.readUInt16BE(at) !== 3 || font.readUInt16BE(at + 2) !== 1 || font.readUInt16BE(sub) !== 4) continue;
    const pairs = font.readUInt16BE(sub + 6) / 2;
    const ends = sub + 14;
    const starts = ends + pairs * 2 + 2;
    const deltas = starts + pairs * 2;
    const ranges = deltas + pairs * 2;
    segments = Array.from({ length: pairs }, (_, n) => ({ end: font.readUInt16BE(ends + n * 2), start: font.readUInt16BE(starts + n * 2),
      delta: font.readInt16BE(deltas + n * 2), rangeAt: ranges + n * 2, range: font.readUInt16BE(ranges + n * 2) }));
  }
  if (!segments.length) throw new Error("В шрифте нет таблицы символов Unicode (cmap 3/1/4).");

  function glyphOf(code: number) {
    if (code > 0xffff) return 0;
    const segment = segments.find(row => row.end >= code);
    if (!segment || segment.start > code) return 0;
    if (!segment.range) return (code + segment.delta) & 0xffff;
    const glyph = font.readUInt16BE(segment.rangeAt + segment.range + (code - segment.start) * 2);
    return glyph ? (glyph + segment.delta) & 0xffff : 0;
  }
  const advance = (glyph: number) => font.readUInt16BE(hmtx + Math.min(glyph, metrics - 1) * 4);
  const location = (glyph: number) => longLoca ? font.readUInt32BE(loca + glyph * 4) : font.readUInt16BE(loca + glyph * 2) * 2;

  /** The parts of a composite glyph (flags: words 0x1, scale 0x8, x-and-y 0x40, two-by-two 0x80, more 0x20). */
  function parts(glyph: number) {
    const start = location(glyph);
    if (location(glyph + 1) === start || font.readInt16BE(glyf + start) >= 0) return [];
    const found: number[] = [];
    let at = glyf + start + 10;
    for (;;) {
      const flags = font.readUInt16BE(at);
      found.push(font.readUInt16BE(at + 2));
      at += 4 + (flags & 0x1 ? 4 : 2) + (flags & 0x8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
      if (!(flags & 0x20)) return found;
    }
  }

  function subset(glyphs: Iterable<number>) {
    const used = new Set<number>([0]);
    const queue = [0, ...glyphs].filter(glyph => glyph < glyphCount);
    for (const glyph of queue) used.add(glyph);
    while (queue.length) {
      for (const part of parts(queue.pop()!)) {
        if (part < glyphCount && !used.has(part)) {
          used.add(part);
          queue.push(part);
        }
      }
    }
    const outlines: Buffer[] = [];
    const offsets = Buffer.alloc((glyphCount + 1) * 4);
    let size = 0;
    for (let glyph = 0; glyph < glyphCount; glyph++) {
      offsets.writeUInt32BE(size, glyph * 4);
      if (!used.has(glyph)) continue;
      const data = font.subarray(glyf + location(glyph), glyf + location(glyph + 1));
      const padded = Buffer.alloc((data.length + 3) & ~3);
      data.copy(padded);
      outlines.push(padded);
      size += padded.length;
    }
    offsets.writeUInt32BE(size, glyphCount * 4);
    const files = new Map<string, Buffer>();
    for (const tag of kept) {
      const found = tables.get(tag);
      if (found) files.set(tag, Buffer.from(font.subarray(found.offset, found.offset + found.length)));
    }
    const headCopy = files.get("head")!;
    headCopy.writeUInt32BE(0, 8);
    headCopy.writeInt16BE(1, 50);
    files.set("glyf", Buffer.concat(outlines));
    files.set("loca", offsets);
    return assemble(files);
  }

  const bbox: [number, number, number, number] = [font.readInt16BE(head + 36), font.readInt16BE(head + 38), font.readInt16BE(head + 40), font.readInt16BE(head + 42)];
  return { unitsPerEm, ascent: font.readInt16BE(hhea + 4), descent: font.readInt16BE(hhea + 6), capHeight, bbox, glyphOf, advance, subset };
}

const checksum = (data: Buffer) => {
  let sum = 0;
  const padded = Buffer.alloc((data.length + 3) & ~3);
  data.copy(padded);
  for (let at = 0; at < padded.length; at += 4) sum = (sum + padded.readUInt32BE(at)) >>> 0;
  return sum;
};

/** A font file of the tables, in tag order, with checksums and the head's adjustment. */
function assemble(tables: Map<string, Buffer>) {
  const tags = [...tables.keys()].sort();
  const count = tags.length;
  const power = 2 ** Math.floor(Math.log2(count));
  const header = Buffer.alloc(12 + count * 16);
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(count, 4);
  header.writeUInt16BE(power * 16, 6);
  header.writeUInt16BE(Math.log2(power), 8);
  header.writeUInt16BE(count * 16 - power * 16, 10);
  const bodies: Buffer[] = [];
  let offset = header.length;
  let headAt = 0;
  tags.forEach((tag, index) => {
    const data = tables.get(tag)!;
    const at = 12 + index * 16;
    header.write(tag, at, 4, "latin1");
    header.writeUInt32BE(checksum(data), at + 4);
    header.writeUInt32BE(offset, at + 8);
    header.writeUInt32BE(data.length, at + 12);
    if (tag === "head") headAt = offset;
    const padded = Buffer.alloc((data.length + 3) & ~3);
    data.copy(padded);
    bodies.push(padded);
    offset += padded.length;
  });
  const file = Buffer.concat([header, ...bodies]);
  file.writeUInt32BE((0xb1b0afba - checksum(file)) >>> 0, headAt + 8);
  return file;
}
