// Builds small synthetic PDFs for tests: every page is a list of text cells written in stream order.
// A single-byte font with a ToUnicode map carries any characters (₽, Cyrillic) without embedding a font.

export type Cell = { text: string; x: number; y: number };

export function syntheticPdf(pages: readonly (readonly Cell[])[]): Uint8Array {
  const chars = [...new Set(pages.flatMap(page => page.flatMap(cell => [...cell.text])))];
  if (chars.length > 250) throw new Error("Слишком много разных символов для синтетического PDF.");
  const code = new Map(chars.map((char, index) => [char, index + 1]));
  const hex = (value: number, width: number) => value.toString(16).toUpperCase().padStart(width, "0");
  const encode = (text: string) => [...text].map(char => hex(code.get(char)!, 2)).join("");
  const unicode = (char: string) => Array.from({ length: char.length }, (_, i) => hex(char.charCodeAt(i), 4)).join("");
  const cmap = [
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Synthetic def /CMapType 2 def",
    "1 begincodespacerange <00> <FF> endcodespacerange",
    `${chars.length} beginbfchar`,
    ...chars.map(char => `<${hex(code.get(char)!, 2)}> <${unicode(char)}>`),
    "endbfchar endcmap CMapName currentdict /CMap defineresource pop end end",
  ].join("\n");

  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  const pageIds = pages.map((_, index) => 5 + index * 2);
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add(`<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`);
  add(`<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 1 /LastChar ${chars.length} ` +
    `/Widths [${chars.map(() => 500).join(" ")}] /ToUnicode 4 0 R >>`);
  add(`<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`);
  for (const [index, page] of pages.entries()) {
    const content = page.map(cell => `BT /F1 9 Tf ${cell.x} ${cell.y} Td <${encode(cell.text)}> Tj ET`).join("\n");
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> ` +
      `/Contents ${pageIds[index] + 1} 0 R >>`);
    add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  }

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, body] of objects.entries()) {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array([...out].map(char => char.charCodeAt(0)));
}

/** Lays lines out top to bottom; a line given as an array becomes cells on one row, left to right. */
export function page(lines: readonly (string | readonly string[])[]): Cell[] {
  return lines.flatMap((line, row) => (typeof line === "string" ? [line] : line)
    .map((text, column) => ({ text, x: 40 + column * 120, y: 800 - row * 12 })));
}

function assemble(objects: readonly string[], trailer = "") {
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (const [index, body] of objects.entries()) {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailer}>>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

/** A one-page PDF with the standard security handler and a user password the reader does not know. */
export function encryptedPdf() {
  const hex = (byte: string) => `<${byte.repeat(32)}>`;
  const text = assemble([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>",
    `<< /Filter /Standard /V 1 /R 2 /O ${hex("AB")} /U ${hex("CD")} /P -44 >>`,
  ], `/Encrypt 4 0 R /ID [${hex("01").slice(0, 34)}> ${hex("01").slice(0, 34)}>] `);
  return new Uint8Array([...text].map(char => char.charCodeAt(0)));
}

/** A small file whose one Flate stream inflates to `repeat` text operations: a decompression bomb in miniature. */
export function compressedBombPdf(deflate: (data: Uint8Array) => Uint8Array, repeat: number) {
  return pdfWithStream(deflate(new TextEncoder().encode("BT /F1 9 Tf 10 10 Td (a) Tj ET\n".repeat(repeat))));
}

/**
 * A one-page PDF whose content stream is `content` with the given stream dictionary entries (default: Flate).
 * `indirectLength` puts /Length in its own object, as some producers do.
 */
export function pdfWithStream(content: Uint8Array, entries = "/Filter /FlateDecode", indirectLength = false) {
  const head = assemble([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${indirectLength ? "6 0 R" : content.length} ${entries} >>\nstream\n@@STREAM@@\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    String(content.length),
  ]);
  // Offsets were counted with a placeholder; rebuild with the binary stream in its place and fixed offsets.
  const [before, after] = head.split("@@STREAM@@");
  const shift = content.length - "@@STREAM@@".length;
  const fixed = after.replace(/(\d{10}) 00000 n /g, (line, offset) => Number(offset) > before.length
    ? `${String(Number(offset) + shift).padStart(10, "0")} 00000 n ` : line)
    .replace(/startxref\n(\d+)/, (_, offset) => `startxref\n${Number(offset) + shift}`);
  const bytes = (text: string) => new Uint8Array([...text].map(char => char.charCodeAt(0)));
  return new Uint8Array([...bytes(before), ...content, ...bytes(fixed)]);
}

/**
 * LZW as PDF's LZWDecode reads it (EarlyChange 1), kept at 9-bit codes by a clear code before the table grows: enough
 * for tests, simple to trust (pdf.js reads it back in the tests).
 */
export function lzw(data: Uint8Array) {
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  const put = (code: number) => {
    buffer = (buffer << 9) | code;
    bits += 9;
    while (bits >= 8) {
      out.push((buffer >> (bits - 8)) & 0xff);
      bits -= 8;
    }
    buffer &= (1 << bits) - 1;
  };
  let table = new Map<number, number>();
  let next = 258;
  put(256);
  let current = -1;
  for (const byte of data) {
    if (current < 0) {
      current = byte;
      continue;
    }
    const key = current * 256 + byte;
    const known = table.get(key);
    if (known !== undefined) {
      current = known;
      continue;
    }
    put(current);
    table.set(key, next++);
    current = byte;
    if (next >= 500) {
      put(current);
      put(256);
      table = new Map();
      next = 258;
      current = -1;
    }
  }
  if (current >= 0) put(current);
  put(257);
  if (bits > 0) out.push((buffer << (8 - bits)) & 0xff);
  return new Uint8Array(out);
}

export const hex = (data: Uint8Array) => new TextEncoder().encode(Buffer.from(data).toString("hex") + ">");
