// How much a PDF's streams decode to, measured before pdf.js runs, so a decompression bomb is refused cheaply.
// Conservative: every stream is measured whatever its dictionary looks like; filter chains are decoded in order;
// a filter this check does not know refuses the file.
import { constants, inflateSync } from "node:zlib";

/** Filters whose output pdf.js does not inflate while reading text, or that only shrink: counted at their input size. */
const passThrough = new Set(["DCTDecode", "DCT", "JPXDecode", "CCITTFaxDecode", "CCF", "JBIG2Decode", "Crypt"]);

class OverBudget extends Error {}

/** The dictionary just before `stream`: the balanced `<< … >>` that ends there (nested dictionaries included). */
function dictionaryBefore(text: string, at: number) {
  let end = at;
  while (end > 0 && /\s/.test(text[end - 1])) end--;
  if (text.slice(end - 2, end) !== ">>") return "";
  let depth = 0;
  for (let index = end - 1; index > 0; index--) {
    const pair = text.slice(index - 1, index + 1);
    if (pair === ">>") {
      depth++;
      index--;
    } else if (pair === "<<") {
      depth--;
      index--;
      if (depth === 0) return text.slice(index, end);
    }
  }
  return "";
}

/** The filter names of a stream dictionary, in order: `/Filter /X` or `/Filter [/X /Y]`. */
function filtersOf(dictionary: string) {
  const match = /\/Filter\s*(\[[^\]]*\]|\/[^\s/<>[\]()]+)/.exec(dictionary);
  if (!match) return [];
  return [...match[1].matchAll(/\/([^\s/<>[\]()]+)/g)].map(name => name[1]);
}

function asciiHex(data: Buffer) {
  const digits = data.toString("latin1").replace(/>.*$/s, "").replace(/[^0-9a-f]/gi, "");
  return Buffer.from(digits.length % 2 ? digits + "0" : digits, "hex");
}

function ascii85(data: Buffer, left: number) {
  const text = data.toString("latin1").replace(/~>.*$/s, "").replace(/\s+/g, "");
  const out: number[] = [];
  let group: number[] = [];
  const flush = (count: number) => {
    let value = 0;
    for (const digit of [...group, ...Array(5 - group.length).fill(84)]) value = value * 85 + digit;
    for (let shift = 3; shift >= 4 - count; shift--) out.push((value >>> (shift * 8)) & 0xff);
    group = [];
  };
  for (const char of text) {
    if (char === "z" && group.length === 0) out.push(0, 0, 0, 0);
    else if (char >= "!" && char <= "u") {
      group.push(char.charCodeAt(0) - 33);
      if (group.length === 5) flush(4);
    }
    if (out.length > left) throw new OverBudget();
  }
  if (group.length) flush(group.length - 1);
  return Buffer.from(out);
}

/** LZW output size only (EarlyChange 1): a new entry is always one byte longer than the previous code's string. */
function lzwLength(data: Buffer, left: number) {
  const lengths = new Uint32Array(4096);
  for (let code = 0; code < 256; code++) lengths[code] = 1;
  let next = 258;
  let width = 9;
  let previous = -1;
  let total = 0;
  let buffer = 0;
  let bits = 0;
  for (const byte of data) {
    buffer = ((buffer << 8) | byte) >>> 0;
    bits += 8;
    while (bits >= width) {
      const code = (buffer >>> (bits - width)) & ((1 << width) - 1);
      bits -= width;
      if (code === 257) return total;
      if (code === 256) {
        next = 258;
        width = 9;
        previous = -1;
        continue;
      }
      let length: number;
      if (code < next) length = lengths[code];
      else if (code === next && previous >= 0) length = lengths[previous] + 1;
      else return total;
      if (previous >= 0 && next < 4096) lengths[next++] = lengths[previous] + 1;
      total += length;
      if (total > left) throw new OverBudget();
      previous = code;
      if (next + 1 >= 1 << width && width < 12) width++;
    }
  }
  return total;
}

function runLengthSize(data: Buffer, left: number) {
  let total = 0;
  for (let index = 0; index < data.length;) {
    const length = data[index];
    if (length === 128) break;
    if (length < 128) {
      total += length + 1;
      index += length + 2;
    } else {
      total += 257 - length;
      index += 2;
    }
    if (total > left) throw new OverBudget();
  }
  return total;
}

/** Decodes one stream through its filters; the size it decodes to. */
function decodedSize(data: Buffer, filters: readonly string[], left: number): number {
  let current = data;
  for (const [index, filter] of filters.entries()) {
    const last = index === filters.length - 1;
    if (passThrough.has(filter)) return current.length;
    if (filter === "FlateDecode" || filter === "Fl") {
      const limit = { maxOutputLength: Math.max(1, left + 1) };
      try {
        current = inflateSync(current, limit);
      } catch (error) {
        if (error instanceof RangeError || (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw new OverBudget();
        // Damaged data: what inflates before the damage (as pdf.js reads it), or nothing at all.
        try {
          current = inflateSync(current, { ...limit, finishFlush: constants.Z_SYNC_FLUSH });
        } catch (again) {
          if (again instanceof RangeError || (again as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw new OverBudget();
          current = Buffer.alloc(0);
        }
      }
    } else if (filter === "ASCIIHexDecode" || filter === "AHx") current = asciiHex(current);
    else if (filter === "ASCII85Decode" || filter === "A85") current = ascii85(current, left);
    else if (filter === "LZWDecode" || filter === "LZW") {
      if (!last) throw new OverBudget();
      return lzwLength(current, left);
    } else if (filter === "RunLengthDecode" || filter === "RL") {
      if (!last) throw new OverBudget();
      return runLengthSize(current, left);
    } else throw new OverBudget();
    if (current.length > left) throw new OverBudget();
  }
  return current.length;
}

/**
 * True when all streams of the file decode to at most `budget` bytes in total. An encrypted file is not measured
 * here (its streams cannot be read without the key): pdf.js asks for the password or runs under the parent's watch.
 */
export function withinDecodeBudget(bytes: Buffer, budget: number) {
  const text = bytes.toString("latin1");
  if (/\/Encrypt\s/.test(text)) return true;
  const start = /stream\r?\n/g;
  let left = budget;
  try {
    for (let match = start.exec(text); match; match = start.exec(text)) {
      if (text.slice(match.index - 3, match.index) === "end") continue;
      const dictionary = dictionaryBefore(text, match.index);
      if (!dictionary) continue;
      const begin = match.index + match[0].length;
      const direct = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dictionary);
      const marked = text.indexOf("endstream", begin);
      const end = direct && begin + Number(direct[1]) <= text.length ? begin + Number(direct[1]) : marked;
      if (end <= begin) continue;
      left -= decodedSize(bytes.subarray(begin, end), filtersOf(dictionary), left);
      if (left < 0) return false;
      start.lastIndex = end;
    }
  } catch (error) {
    if (error instanceof OverBudget) return false;
    throw error;
  }
  return true;
}
