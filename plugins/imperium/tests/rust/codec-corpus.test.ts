// ADR-0013 §3а. Набор T449 сохраняет проверки адаптера и паритета, точные отказы задаёт корпус v2.
// Независимый корпус QA (T449) и паритет — на стороне TypeScript и на настоящем wasm (PR-01, ADR-0013 §3а).
// Фикстуры лежат без изменений в rust/crates/imperium-bridge/fixtures/codec-qa (происхождение — README каталога).
//  1. Строгий разбор адаптера (`parseStrictJson`) отвергает все 307 reject и принимает канонический вывод 155 accept.
//  2. Голый конвейер JSON.parse + canonicalBytes принимает ровно те 32 входа, что назвал QA (ts-divergences.json): он не кодек.
//  3. Rust (настоящий wasm) и TypeScript canonicalBytes дают одни байты на 500 структурах паритета.
//  4. wasm как кодек на конвертах: accept → ok:true и тот же вывод; reject → никогда ok:true.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { createRustCore, RustCoreError, parseStrictJson } from "../../src/adapters/bb/rust-core.ts";
import { StrictJsonError, strictEncode, strictParse } from "../../src/adapters/bb/strict-json.ts";
import { canonicalBytes, utf8Decode } from "../../src/core/federation/protocol/canonical-json.ts";
import { buildCoreWasm, loadRawHost } from "../support/rust-artifact.ts";

// ADR-0013 §5.1: тест, создавший экземпляр ядра, освобождает его.
const owned: { dispose(): void }[] = [];
const own = <Core extends { dispose(): void }>(core: Core): Core => (owned.push(core), core);
afterEach(() => {
  for (const core of owned.splice(0)) core.dispose();
});

const DIR = join(dirname(fileURLToPath(import.meta.url)), "../../rust/crates/imperium-bridge/fixtures/codec-qa");
const read = (name: string): unknown => JSON.parse(readFileSync(join(DIR, name), "utf8"));

type Part = { text?: string; hex?: string; repeat?: { text?: string; hex?: string; count: number } };
type Form = { text?: string; hex?: string; gen?: Part[] };
interface Case {
  id: string;
  group: string;
  input: Form;
  expect: { result: "accept" | "reject" | "undefined"; output?: Form; category?: string; offset?: number };
}
const enc = new TextEncoder();
const bytesOf = (form: Part | Form): Uint8Array => {
  if (form.text !== undefined) return enc.encode(form.text);
  if (form.hex !== undefined) return Uint8Array.from(Buffer.from(form.hex, "hex"));
  const parts = "gen" in form && form.gen !== undefined ? form.gen : [];
  const chunks = parts.map((p) => {
    if (p.repeat === undefined) return bytesOf(p);
    const unit = bytesOf(p.repeat);
    const out = new Uint8Array(unit.length * p.repeat.count);
    for (let i = 0; i < p.repeat.count; i += 1) out.set(unit, i * unit.length);
    return out;
  });
  return Buffer.concat(chunks);
};

const cases = (read("codec-corpus.json") as { cases: Case[] }).cases;
const accepts = cases.filter((c) => c.expect.result === "accept");
const rejects = cases.filter((c) => c.expect.result === "reject");
const refused = (fn: () => unknown): boolean => {
  try {
    fn();
    return false;
  } catch (error) {
    return error instanceof RustCoreError && error.code === "core_response_invalid";
  }
};

/** Голый конвейер без строгих проверок адаптера (то, что делал бы код с `JSON.parse`). */
const naive = (bytes: Uint8Array): boolean => {
  if (bytes.length > 16 * 1024 * 1024) return false; // проверка размера тривиальна и в счёт QA не входит
  try {
    const text = utf8Decode(bytes);
    if (text === null) return false;
    canonicalBytes(JSON.parse(text), { safeIntegers: true });
    return true;
  } catch {
    return false;
  }
};

describe("строгий путь TypeScript на корпусе QA", () => {
  it("корпус: 478 входов (155 / 307 / 16)", () => {
    expect([cases.length, accepts.length, rejects.length]).toEqual([478, 155, 307]);
  });

  it("все 307 reject отвергаются строгим разбором (core_response_invalid)", () => {
    const accepted = rejects.filter((c) => !refused(() => parseStrictJson(bytesOf(c.input))));
    expect(accepted.map((c) => c.id)).toEqual([]);
  }, 60_000);

  it("канонический вывод всех 155 accept проходит строгий разбор и повторно кодируется в те же байты", () => {
    for (const c of accepts) {
      const out = bytesOf(c.expect.output as Form);
      const value = parseStrictJson(out);
      expect(Buffer.from(canonicalBytes(value, { safeIntegers: true })).equals(Buffer.from(out)), c.id).toBe(true);
    }
  }, 60_000);

  it("не канонический вход accept строгий разбор НЕ принимает как ответ ядра (ответ обязан быть каноническим)", () => {
    const nonCanonical = accepts.filter((c) => !Buffer.from(bytesOf(c.input)).equals(Buffer.from(bytesOf(c.expect.output as Form))));
    expect(nonCanonical.length).toBeGreaterThan(20);
    for (const c of nonCanonical) expect(refused(() => parseStrictJson(bytesOf(c.input))), c.id).toBe(true);
  }, 60_000);

  it("BOM не срезается декодером: ответ с BOM отвергается", () => {
    expect(refused(() => parseStrictJson(Uint8Array.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d])))).toBe(true);
  });

  it("голый JSON.parse + canonicalBytes принимает ровно 32 входа из ts-divergences.json — он не кодек", () => {
    const listed = (read("ts-divergences.json") as Array<{ id: string; kind: string }>).filter((d) => d.kind === "reject_but_ts_accepts").map((d) => d.id).sort();
    const acceptedByNaive = rejects.filter((c) => naive(bytesOf(c.input))).map((c) => c.id).sort();
    expect(acceptedByNaive).toHaveLength(32);
    expect(acceptedByNaive).toEqual(listed);
    // И строгий путь адаптера отвергает каждый из них.
    for (const id of acceptedByNaive) {
      const c = rejects.find((x) => x.id === id) as Case;
      expect(refused(() => parseStrictJson(bytesOf(c.input))), id).toBe(true);
    }
  }, 60_000);
});

describe("настоящий wasm на корпусе и паритете", () => {
  let host: Awaited<ReturnType<typeof loadRawHost>>;
  beforeAll(async () => {
    host = await loadRawHost(buildCoreWasm().bytes);
  }, 120_000);

  const dec = new TextDecoder();
  const call = (payload: Uint8Array): { status: number; text: string } => {
    const head = enc.encode('{"abi":1,"schema":1,"op":"echo","payload":');
    const r = host.call(Buffer.concat([head, payload, enc.encode("}")]));
    return { status: r.status, text: dec.decode(r.output) };
  };

  it("паритет: 500 структур — Rust, TypeScript canonicalBytes и эталон корпуса дают одни байты", () => {
    const parity = read("codec-parity.json") as { count: number; cases: Array<{ id: string; input: string; canonical_hex: string }> };
    expect(parity.cases).toHaveLength(500);
    for (const c of parity.cases) {
      const want = Buffer.from(c.canonical_hex, "hex");
      expect(Buffer.from(canonicalBytes(JSON.parse(c.input), { safeIntegers: true })).equals(want), `${c.id} TS`).toBe(true);
      const reply = call(enc.encode(c.input));
      expect(reply.status, c.id).toBe(0);
      expect(reply.text, `${c.id} Rust`).toBe(`{"abi":1,"ok":true,"result":${want.toString("utf8")},"schema":1}`);
    }
  });

  it("accept: wasm возвращает тот же канонический вывод (кроме групп depth/size — вложение в конверт сдвигает границы)", () => {
    const sample = accepts.filter((c) => c.group !== "depth" && c.group !== "size");
    expect(sample.length).toBeGreaterThan(130);
    for (const c of sample) {
      const reply = call(bytesOf(c.input));
      expect(reply.status, c.id).toBe(0);
      expect(reply.text, c.id).toBe(`{"abi":1,"ok":true,"result":${Buffer.from(bytesOf(c.expect.output as Form)).toString("utf8")},"schema":1}`);
    }
  }, 60_000);

  it("reject: wasm не отвечает ok:true ни на один из 307 входов (вход внутри конверта)", () => {
    const bad = rejects.filter((c) => {
      const bytes = bytesOf(c.input);
      if (bytes.length > 1024 * 1024) return false; // большие размеры проверены нативно и лимитами
      const reply = call(bytes);
      return reply.status === 0 && reply.text.includes('"ok":true');
    });
    expect(bad.map((c) => c.id)).toEqual([]);
  }, 60_000);
});

const codeOf = (fn: () => unknown): string | null => {
  try {
    fn();
    return null;
  } catch (error) {
    return error instanceof StrictJsonError ? error.code : `не StrictJsonError: ${String(error)}`;
  }
};

describe("strictParse/strictEncode (ADR-0013 §3а) на корпусе QA: тот же исход, что у Rust", () => {
  const MIB = 1024 * 1024;
  const undefinedCases = cases.filter((c) => c.expect.result === "undefined");

  it("155 accept: вывод strictEncode(strictParse(вход)) совпадает с ожиданием байт в байт", () => {
    const bad = accepts.filter((c) => !Buffer.from(strictEncode(strictParse(bytesOf(c.input)))).equals(Buffer.from(bytesOf(c.expect.output as Form))));
    expect(bad.map((c) => c.id)).toEqual([]);
  }, 120_000);

  it("ws-16 из T449 снят в v2, но нарушение escape остаётся отказом", () => {
    const input = cases.find((c) => c.id === "ws-16")!.input;
    expect(() => strictParse(bytesOf(input))).toThrow(expect.objectContaining({ code: "bad_escape", offset: 6 }));
  });

  it("16 бывших undefined определены §3а: все принимаются (Q1 любой верхний уровень, Q2 пробелы, Q3 глубина по контейнерам)", () => {
    expect(undefinedCases).toHaveLength(16);
    for (const c of undefinedCases) expect(codeOf(() => strictParse(bytesOf(c.input))), c.id).toBeNull();
    expect(strictParse(enc.encode("[]"))).toEqual([]);
    expect(strictParse(enc.encode(" {} \n"))).toEqual({});
    expect(codeOf(() => strictParse(enc.encode("{}x")))).toBe("trailing_data");
  });

  it("решения Q6–Q9: порядок проверок и литералы", () => {
    const ctl = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));
    expect(codeOf(() => strictParse(new Uint8Array(17 * MIB)))).toBe("size_limit"); // не invalid_utf8/empty
    expect(codeOf(() => strictParse(enc.encode("")))).toBe("empty");
    expect(codeOf(() => strictParse(ctl("ff")))).toBe("invalid_utf8");
    expect(codeOf(() => strictParse(enc.encode('{"a":1,"a":' + "[".repeat(65))))).toBe("duplicate_key"); // дубль раньше глубины
    expect(codeOf(() => strictParse(enc.encode("[".repeat(65))))).toBe("depth");
    expect(codeOf(() => strictParse(enc.encode('{"a":1,"a":2}x')))).toBe("duplicate_key"); // раньше trailing_data
    expect(codeOf(() => strictParse(enc.encode('{"k":1,"\\u006b":2}')))).toBe("duplicate_key");
    expect(codeOf(() => strictParse(enc.encode('{"\u00e9":1,"e\u0301":2}')))).toBeNull(); // NFC и NFD — различны
    expect(codeOf(() => strictParse(enc.encode("{ }")))).toBeNull();
    expect(codeOf(() => strictEncode(9007199254740992))).toBe("number_range");
    expect(Buffer.from(strictEncode(-9007199254740991)).toString()).toBe("-9007199254740991");
    expect(codeOf(() => strictEncode(JSON.parse("[".repeat(65) + "]".repeat(65))))).toBe("depth");
    expect(Buffer.from(strictEncode("\u001f")).toString()).toBe('"\\u001f"');
  });

  it("__proto__ — обычный ключ, прототип не меняется", () => {
    const v = strictParse(enc.encode('{"__proto__":{"x":1}}')) as Record<string, unknown>;
    expect(Object.getPrototypeOf(v)).toBe(Object.prototype);
    expect(Object.keys(v)).toEqual(["__proto__"]);
  });
});

describe("одинаковый исход на обеих сторонах: strictParse и wasm-кодек", () => {
  let host: Awaited<ReturnType<typeof loadRawHost>>;
  beforeAll(async () => {
    host = await loadRawHost(buildCoreWasm().bytes);
  }, 120_000);

  it("все reject до 1 МиБ: код TypeScript равен коду Rust (message_key core.codec.<код>)", () => {
    const diff: string[] = [];
    let compared = 0;
    for (const c of rejects) {
      const bytes = bytesOf(c.input);
      if (bytes.length > 1024 * 1024) continue;
      compared += 1;
      const ts = codeOf(() => strictParse(bytes));
      const reply = host.call(bytes);
      const text = new TextDecoder().decode(reply.output);
      const m = /"message_key":"core\.codec\.([a-z0-9_]+)"/.exec(text);
      if (reply.status !== 0 || m === null || m[1] !== ts) diff.push(`${c.id}: ts=${String(ts)} rust=${m?.[1] ?? text.slice(0, 80)}`);
    }
    expect(compared).toBeGreaterThan(290);
    expect(diff).toEqual([]);
  }, 120_000);

  it("эхо-ответ Rust проходит строгий разбор адаптера для всех accept (кроме групп depth/size)", () => {
    for (const c of accepts.filter((x) => x.group !== "depth" && x.group !== "size")) {
      const head = enc.encode('{"abi":1,"schema":1,"op":"echo","payload":');
      const reply = host.call(Buffer.concat([head, bytesOf(c.input), enc.encode("}")]));
      const parsed = parseStrictJson(reply.output) as { ok: boolean; result: unknown };
      expect(parsed.ok, c.id).toBe(true);
    }
  }, 120_000);
});

function outcome(input: Uint8Array): string {
  try {
    strictParse(input);
    return "ok";
  } catch (error) {
    if (!(error instanceof StrictJsonError)) throw error;
    return error.code + ":" + error.offset;
  }
}

it.each([["codec-corpus.json", 477], ["codec-extra.json", 152]] as const)(
  "ADR13:T577 корпус v2 %s", (file, count) => {
    const path = join(dirname(fileURLToPath(import.meta.url)), "fixtures", file);
    const raw = readFileSync(path, "utf8");
    const corpus = JSON.parse(raw) as { format: string; cases: Case[] };
    expect(corpus.format).toBe("imperium-codec-corpus/2");
    expect(corpus.cases).toHaveLength(count);
    expect(/"(ambiguity|alt_categories)"\s*:/.test(raw)).toBe(false);
    for (const c of corpus.cases) {
      const input = bytesOf(c.input);
      if (c.expect.result === "accept") {
        const canonical = Buffer.from(bytesOf(c.expect.output!));
        for (const bytes of [input, canonical]) {
          expect(canonical.equals(strictEncode(strictParse(bytes))), c.id).toBe(true);
        }
      } else {
        expect(c.expect.result, c.id).toBe("reject");
        expect(outcome(input), c.id).toBe(c.expect.category + ":" + c.expect.offset);
      }
    }
  }, 120_000,
);

function* mutations(seed: number): Generator<Uint8Array> {
  const base = enc.encode('{"abi":1,"schema":1,"op":"echo","payload":[true,null,"я",1]}');
  const tokens = ["01", "trueX", "}", ",", "\\ud800", "/*", "-a", "[", " "];
  const next = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return seed >>> 0;
  };
  for (let i = 0; i < 100; i += 1) {
    const at = next() % base.length;
    const prefix = base.subarray(0, at);
    if (i % 3 === 0) yield prefix;
    else if (i % 3 === 1) yield Buffer.concat([prefix, Uint8Array.of(next()), base.subarray(at)]);
    else yield Buffer.concat([prefix, enc.encode(tokens[next() % tokens.length]), base.subarray(at + 1)]);
  }
}

it("ADR13:T577 100 000 мутаций, одинаковые коды и смещения в wasm и TS", async () => {
  const host = await loadRawHost(buildCoreWasm().bytes);
  const decoder = new TextDecoder();
  let checked = 0;
  for (let seed = 1; seed <= 1000; seed += 1) {
    for (const input of mutations(seed)) {
      const reply = host.call(input);
      if (reply.status !== 0) throw new Error("ABI status " + reply.status);
      const { error } = JSON.parse(decoder.decode(reply.output));
      const key: string = error?.message_key ?? "";
      const rust = key.startsWith("core.codec.") ? key.slice("core.codec.".length) + ":" + error.params.offset : "ok";
      const ts = outcome(input);
      if (rust !== ts) throw new Error(`seed=${seed} #${checked} Rust=${rust} TS=${ts}`);
      checked += 1;
    }
  }
  expect(checked).toBe(100_000);
}, 120_000);

describe("ADR13:T720 короткие ответы ABI", () => {
  const echo = (count: number) => enc.encode('{"abi":1,"op":"echo","payload":[' + "0,".repeat(count - 1) + '0],"schema":1}');

  it("Q5 лишний токен schema", async () => {
    const built = buildCoreWasm();
    const host = await loadRawHost(built.bytes);
    expect(strictParse(echo(999_991))).toHaveProperty("schema", 1);
    const input = echo(999_992);
    expect(() => strictParse(input)).toThrow(
      expect.objectContaining({ code: "size_limit", offset: 2_000_026, params: { what: "elements" } }),
    );
    const reply = host.call(input);
    expect(reply.status).toBe(0);
    expect(reply.output).toHaveLength(152);
    expect(reply.output).toEqual(enc.encode('{"abi":1,"error":{"code":"invalid_request","message_key":"core.codec.size_limit","params":{"offset":"2000026","what":"elements"}},"ok":false,"schema":1}'));
    const core = own(createRustCore({ artifactPath: built.path }));
    await core.start();
    expect(() => core.call("echo", new Array<number>(999_992).fill(0))).toThrow(
      expect.objectContaining({ code: "invalid_request", params: { offset: "2000026", what: "elements" } }),
    );
    expect(core.state()).toBe("ready");
    expect(core.call("echo", 42)).toBe(42);
  }, 120_000);

  it("Q9 байтовый предел ответа", async () => {
    const built = buildCoreWasm({ testOps: true });
    const host = await loadRawHost(built.bytes);
    const reply = host.call(enc.encode('{"abi":1,"op":"test_big","payload":{"bytes":16777216},"schema":1}'));
    expect(reply.status).toBe(0);
    expect(reply.output).toHaveLength(139);
    expect(reply.output).toEqual(enc.encode('{"abi":1,"error":{"code":"limit_exceeded","message_key":"core.error.limit_exceeded","params":{"direction":"output"}},"ok":false,"schema":1}'));
    const core = own(createRustCore({ artifactPath: built.path }));
    await core.start();
    expect(() => core.call("test_big", { bytes: 16_777_216 })).toThrow(
      expect.objectContaining({ code: "limit_exceeded", params: { direction: "output" } }),
    );
    expect(core.state()).toBe("ready");
    expect(core.call("echo", 42)).toBe(42);
  }, 120_000);
});
