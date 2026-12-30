// Паритет кодека Rust с TypeScript `canonicalBytes` (ADR-0013 §3а (г); карточка pr-rust.md, проверка 9):
// канонический вывод Rust для 500 структур равен байт в байт JCS из src/core/federation/protocol/canonical-json.ts.
// Rust получает НЕканоническую запись (порядок ключей, пробелы, экранирование \u, \/), TypeScript — значение.
import { beforeAll, describe, expect, it } from "vitest";
import { canonicalBytes } from "../../src/core/federation/protocol/canonical-json.ts";
import { buildCoreWasm, loadRawHost } from "../support/rust-artifact.ts";

type J = null | boolean | number | string | J[] | { [k: string]: J };
let host: Awaited<ReturnType<typeof loadRawHost>>;
beforeAll(async () => {
  host = await loadRawHost(buildCoreWasm().bytes);
}, 120_000);

/** xorshift32: детерминированный источник. */
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s;
  };
}

const CHARS = ['a', 'Z', '0', ' ', '"', "\\", "/", "\n", "\t", "\u0000", "\u001f", "\u007f", "é", "ß", "я", "\u2028", "\u2029", "\uff5e", "\ud7ff", "\ue000", "\uffff", "😀", "𝒳", "\u{10ffff}"];
const INTS = [0, 1, -1, 7, 42, 255, 65535, 2 ** 31, -(2 ** 31), Number.MAX_SAFE_INTEGER, -Number.MAX_SAFE_INTEGER, 1700000000123];

function str(r: () => number): string {
  let s = "";
  for (let i = 0, n = r() % 9; i < n; i += 1) s += CHARS[r() % CHARS.length];
  return s;
}

function gen(r: () => number, depth: number): J {
  const kind = r() % (depth >= 6 ? 4 : 7);
  switch (kind) {
    case 0: return null;
    case 1: return r() % 2 === 0;
    case 2: return INTS[r() % INTS.length] as number;
    case 3: return str(r);
    case 4:
    case 5: return Array.from({ length: r() % 5 }, () => gen(r, depth + 1));
    default: {
      const o: { [k: string]: J } = {};
      for (let i = 0, n = r() % 6; i < n; i += 1) o[str(r)] = gen(r, depth + 1);
      return o;
    }
  }
}

function ws(r: () => number): string {
  return [" ", "", "\n", "\t ", "\r\n"][r() % 5] as string;
}

/** Неканоническая запись значения: случайный порядок ключей, пробелы, \u- и \/-экранирование. */
function render(v: J, r: () => number): string {
  if (v === null) return "null";
  if (typeof v === "boolean" || typeof v === "number") return String(v);
  if (typeof v === "string") return renderString(v, r);
  if (Array.isArray(v)) return `[${ws(r)}${v.map((x) => render(x, r)).join(`${ws(r)},${ws(r)}`)}${ws(r)}]`;
  const keys = Object.keys(v);
  for (let i = keys.length - 1; i > 0; i -= 1) {
    const j = r() % (i + 1);
    [keys[i], keys[j]] = [keys[j] as string, keys[i] as string];
  }
  return `{${ws(r)}${keys.map((k) => `${renderString(k, r)}${ws(r)}:${ws(r)}${render(v[k] as J, r)}`).join(`${ws(r)},${ws(r)}`)}${ws(r)}}`;
}

function renderString(s: string, r: () => number): string {
  let out = '"';
  for (const ch of s) {
    const cp = ch.codePointAt(0) as number;
    const escape = r() % 3 === 0;
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "/" && escape) out += "\\/";
    else if (cp < 0x20) out += `\\u${cp.toString(16).padStart(4, "0")}`;
    else if (escape && cp > 0xffff) out += `\\u${(0xd800 + ((cp - 0x10000) >> 10)).toString(16)}\\u${(0xdc00 + ((cp - 0x10000) & 0x3ff)).toString(16)}`.toUpperCase().replaceAll("\\U", "\\u");
    else if (escape) out += `\\u${cp.toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return `${out}"`;
}

describe("паритет с TypeScript canonicalBytes: 500 структур, байт в байт", () => {
  it("echo возвращает канонический вывод, равный JCS TypeScript", () => {
    const r = rng(20261219);
    const enc = new TextEncoder();
    let distinctShapes = 0;
    for (let i = 0; i < 500; i += 1) {
      const value = gen(r, 0);
      const text = `{"abi":1,"schema":1,"op":"echo","payload":${render(value, r)}}`;
      const reply = host.call(enc.encode(text));
      expect(reply.status).toBe(0);
      const expected = new Uint8Array([...enc.encode('{"abi":1,"ok":true,"result":'), ...canonicalBytes(value, { safeIntegers: true }), ...enc.encode(',"schema":1}')]);
      expect(Buffer.from(reply.output).equals(Buffer.from(expected)), `структура ${i}: ${new TextDecoder().decode(reply.output).slice(0, 200)}`).toBe(true);
      if (typeof value === "object" && value !== null) distinctShapes += 1;
    }
    expect(distinctShapes).toBeGreaterThan(150); // выборка содержит достаточно контейнеров
  });

  it("порядок ключей — по кодовым единицам UTF-16, не по байтам UTF-8", () => {
    const value = { "\uff5e": 1, "😀": 2, "\ue000": 3, a: 4 };
    const reply = host.call(new TextEncoder().encode(`{"abi":1,"schema":1,"op":"echo","payload":${JSON.stringify(value)}}`));
    const expected = new TextDecoder().decode(canonicalBytes(value, { safeIntegers: true }));
    expect(new TextDecoder().decode(reply.output)).toBe(`{"abi":1,"ok":true,"result":${expected},"schema":1}`);
    expect(expected.indexOf("😀")).toBeLessThan(expected.indexOf("\uff5e")); // суррогатная пара D83D идёт раньше U+FF5E
  });
});
